import os
import sqlite3
from contextlib import closing
from pathlib import Path
from threading import RLock
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import learning
from .catalog import enrich_tracks, stats
from .local import local_router
from .mobile import mobile_router
from .sequence import (
    Action,
    Playlist,
    Session,
    SessionState,
    SimilarityGraph,
    Track,
    apply,
    comparable_counts,
    estimate_energy,
    fill,
    has_features,
    make_session,
    style_keys,
    tags,
)
from .spotify import spotify_router

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"


class Demo(Playlist):
    catalog_rows: int


class Rating(BaseModel):
    occurrence_id: int
    pass_number: int | None = Field(default=None, ge=1)
    song: Literal["like", "dislike"] | None = None
    placement: Literal["like", "dislike"] | None = None


class Coverage(BaseModel):
    total: int
    with_recording_id: int
    with_energy_estimate: int
    with_comparable_peer: int
    comparable_pairs: int
    possible_pairs: int
    with_features: int
    with_tags: int
    with_styles: int
    with_tempo: int
    with_loudness: int
    with_acousticbrainz_loudness: int
    with_onset_rate: int


def measure_coverage(tracks: list[Track]) -> Coverage:
    covered, pairs = comparable_counts(tracks)
    return Coverage(
        total=len(tracks),
        with_recording_id=sum(bool(t.recording_id) for t in tracks),
        with_energy_estimate=sum(estimate_energy(t) is not None for t in tracks),
        with_comparable_peer=covered,
        comparable_pairs=pairs,
        possible_pairs=len(tracks) * (len(tracks) - 1) // 2,
        with_features=sum(has_features(t) for t in tracks),
        with_tags=sum(bool(tags(t)) for t in tracks),
        with_styles=sum(bool(style_keys(t)) for t in tracks),
        with_tempo=sum(t.tempo is not None for t in tracks),
        with_loudness=sum(t.loudness is not None for t in tracks),
        with_acousticbrainz_loudness=sum(t.ab_loudness is not None for t in tracks),
        with_onset_rate=sum(t.onset_rate is not None for t in tracks),
    )


def create_app(database: Path | None = None) -> FastAPI:
    app = FastAPI(title="DQueue", version="0.1.0")
    db_path = database or Path(os.environ.get("DQUEUE_DB", DATA / "dqueue.sqlite3"))
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path)) as connection, connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, state TEXT)")
        learning.initialize(connection)

    origins = os.environ.get("DQUEUE_CORS_ORIGINS", "http://localhost:8081,http://127.0.0.1:8081")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[*origins.split(","), "http://127.0.0.1:8000"],
        allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["Content-Type", "Authorization"],
        allow_credentials=True,
    )

    transient: dict[str, Session] = {}
    transient_lock = RLock()

    def load(connection: sqlite3.Connection, session_id: str) -> Session:
        if session_id in transient:
            return transient[session_id].model_copy(deep=True)
        row = connection.execute("SELECT state FROM sessions WHERE id=?", (session_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "Sesión no encontrada.")
        return Session.model_validate_json(row[0])

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/catalog/stats")
    def catalog_stats() -> dict:
        return stats()

    @app.get("/api/demo")
    def demo() -> Demo:
        path = DATA / "demo.json"
        if not path.is_file():
            raise HTTPException(503, "Prepara el catálogo con scripts/prepare_demo.py.")
        return Demo.model_validate_json(path.read_text(encoding="utf-8"))

    @app.post("/api/coverage")
    def coverage(playlist: Playlist) -> Coverage:
        return measure_coverage(enrich_tracks(playlist.tracks))

    @app.post("/api/sessions", status_code=201)
    def create_session(playlist: Playlist) -> Session:
        session = make_session(uuid4().hex, playlist.title, enrich_tracks(playlist.tracks))
        if any(track.spotify_uri for track in session.tracks):
            with transient_lock:
                transient[session.id] = session
            return session
        with closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute(
                "INSERT INTO sessions VALUES (?, ?)", (session.id, session.model_dump_json())
            )
        return session

    @app.get("/api/sessions/{session_id}")
    def read_session(session_id: str) -> Session:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection:
            return load(connection, session_id)

    @app.get("/api/sessions/{session_id}/neighbors/{occurrence_id}")
    def neighbors(session_id: str, occurrence_id: int, limit: int = Query(5, ge=1, le=50)):
        with transient_lock, closing(sqlite3.connect(db_path)) as connection:
            session = load(connection, session_id)
            if not 1 <= occurrence_id <= len(session.tracks):
                raise HTTPException(404, "Esta pista no está en la playlist.")
            graph = learning.graph_for(connection, session, None, external=session_id in transient)
            node = session.tracks[occurrence_id - 1]
            return {
                "occurrence_id": node.id,
                "energy_label": graph.labels.get(node.id),
                "ambiences": graph.ambiences.get(node.id, []),
                "energy_estimate": graph.energy(node),
                "neighbors": [
                    {"id": i, "distance": round(value, 5)}
                    for value, i in graph.neighbors(node, session.tracks, limit)
                ],
            }

    @app.get("/api/sessions/{session_id}/evidence")
    def evidence(session_id: str):
        with transient_lock, closing(sqlite3.connect(db_path)) as connection:
            session = load(connection, session_id)
            if session_id in transient:
                raise HTTPException(
                    422, "Solo hay datos de aprendizaje en sesiones independientes."
                )
            return learning.evidence(connection, session)

    @app.get("/api/sessions/{session_id}/review")
    def review_summary(session_id: str):
        with transient_lock, closing(sqlite3.connect(db_path)) as connection:
            session = load(connection, session_id)
            if session_id in transient:
                raise HTTPException(422, "Solo se valoran sesiones independientes.")
            return {
                "current": learning.pass_summary(connection, session),
                "reviews": learning.reviews(connection, session),
                "coverage": measure_coverage(session.tracks),
            }

    @app.get("/api/sessions/{session_id}/comparison")
    def compare_windows(session_id: str):
        with transient_lock, closing(sqlite3.connect(db_path)) as connection:
            session = load(connection, session_id)
            if session_id in transient:
                raise HTTPException(422, "Solo se comparan sesiones independientes.")
            if session.current_id is None:
                raise HTTPException(422, "Elige una pista para comparar.")
            personal = learning.graph_for(connection, session, None)
        windows = {}
        for method, graph in (
            ("base", SimilarityGraph()),
            ("labels", SimilarityGraph(labels=personal.labels, ambiences=personal.ambiences)),
            ("personal", personal),
        ):
            fill(session, graph, reset=True)
            windows[method] = session.upcoming.copy()
        return {
            "algorithm": learning.ALGORITHM,
            "revision": session.revision,
            "current_id": session.current_id,
            "manual_queue": session.manual_queue,
            "windows": windows,
        }

    @app.post("/api/sessions/{session_id}/review")
    def review_pass(session_id: str, review: learning.Review):
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            session = load(connection, session_id)
            if session_id in transient:
                raise HTTPException(422, "Solo se valoran sesiones independientes.")
            if review.pass_number != session.pass_number:
                raise HTTPException(409, "La pasada cambió. Actualiza la valoración.")
            try:
                learning.save_review(connection, session, review)
            except ValueError as error:
                raise HTTPException(422, str(error)) from error
            return learning.reviews(connection, session)[-1]

    @app.post("/api/sessions/{session_id}/actions")
    def update_session(
        session_id: str, command: Action, compact: bool = False
    ) -> Session | SessionState:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            session = load(connection, session_id)
            if session.revision != command.revision:
                raise HTTPException(409, "La sesión cambió. Vuelve a intentar la acción.")
            external = session_id in transient
            if (
                not external
                and command.kind == "add"
                and command.track
                and command.track.spotify_uri
            ):
                session.id = uuid4().hex
                external = True
            previous = session.tracks[session.current_id - 1] if session.current_id else None
            queued = session.manual_queue[0] if session.manual_queue else None
            try:
                if command.kind in ("label", "ambience"):
                    if external:
                        raise ValueError("Las etiquetas son solo para sesiones independientes.")
                    learning.label(connection, session, command)
                graph = learning.graph_for(connection, session, command.period, external=external)
                apply(session, command, graph)
            except ValueError as error:
                raise HTTPException(422, str(error)) from error
            if external:
                transient[session.id] = session
            else:
                learning.record_change(connection, session, command, previous, queued, graph)
                connection.execute(
                    "UPDATE sessions SET state=? WHERE id=?",
                    (session.model_dump_json(), session.id),
                )
        if compact and command.kind != "add":
            return SessionState.model_validate(session.model_dump(exclude={"tracks"}))
        return session

    @app.post("/api/sessions/{session_id}/ratings")
    def rate(session_id: str, rating: Rating) -> Rating:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            session = load(connection, session_id)
            heard = {event.id for event in session.history} | {session.current_id}
            if rating.occurrence_id not in heard or not (rating.song or rating.placement):
                raise HTTPException(422, "Selecciona una valoración de una pista escuchada.")
            if any(track.spotify_uri for track in session.tracks):
                raise HTTPException(
                    422, "Las valoraciones están disponibles en el catálogo independiente."
                )
            if (rating.pass_number or 1) != session.pass_number:
                raise HTTPException(409, "La pasada cambió. Actualiza la valoración.")
            connection.execute(
                "INSERT INTO ratings VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(session, pass_number, occurrence) DO UPDATE SET "
                "song=coalesce(excluded.song, ratings.song), placement=coalesce(excluded.placement, ratings.placement)",
                (
                    session_id,
                    session.pass_number,
                    rating.occurrence_id,
                    rating.song,
                    rating.placement,
                ),
            )
        return rating

    @app.delete("/api/sessions/{session_id}", status_code=204)
    def discard_session(session_id: str) -> None:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            transient.pop(session_id, None)
            connection.execute("DELETE FROM sessions WHERE id=?", (session_id,))
            learning.forget(connection, session_id)

    def purge_spotify_sessions() -> None:
        with transient_lock:
            transient.clear()

    app.include_router(spotify_router(DATA, purge_spotify_sessions))
    app.include_router(local_router())
    app.include_router(mobile_router(db_path))

    media = DATA / "media"
    if media.is_dir():
        app.mount("/media", StaticFiles(directory=media), name="media")
    frontend = ROOT / "client" / "dist"
    if frontend.is_dir():
        app.mount("/", StaticFiles(directory=frontend, html=True), name="client")
    return app


app = create_app()
