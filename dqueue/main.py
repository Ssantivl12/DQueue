import os
import sqlite3
from contextlib import closing
from pathlib import Path
from threading import RLock
from typing import Literal
from uuid import uuid4

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .catalog import enrich_tracks, stats
from .mobile import mobile_router
from .sequence import Action, Session, Track, apply, has_features, make_session
from .spotify import spotify_router

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"


class Playlist(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    tracks: list[Track] = Field(min_length=1, max_length=10_000)


class Demo(Playlist):
    catalog_rows: int


class Rating(BaseModel):
    occurrence_id: int
    song: Literal["like", "dislike"] | None = None
    placement: Literal["like", "dislike"] | None = None


class Coverage(BaseModel):
    total: int
    with_features: int
    with_tags: int
    with_tempo: int
    with_loudness: int
    with_acousticbrainz_loudness: int
    with_onset_rate: int


def create_app(database: Path | None = None) -> FastAPI:
    app = FastAPI(title="DQueue", version="0.1.0")
    db_path = database or Path(os.environ.get("DQUEUE_DB", DATA / "dqueue.sqlite3"))
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(db_path)) as connection, connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, state TEXT)")
        connection.execute(
            "CREATE TABLE IF NOT EXISTS ratings (session TEXT, occurrence INTEGER, "
            "song TEXT, placement TEXT, PRIMARY KEY (session, occurrence))"
        )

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
        return Demo.model_validate_json(path.read_text())

    @app.post("/api/coverage")
    def coverage(playlist: Playlist) -> Coverage:
        tracks = enrich_tracks(playlist.tracks)
        return Coverage(
            total=len(tracks),
            with_features=sum(has_features(t) for t in tracks),
            with_tags=sum(bool(t.tags) for t in tracks),
            with_tempo=sum(t.tempo is not None for t in tracks),
            with_loudness=sum(t.loudness is not None for t in tracks),
            with_acousticbrainz_loudness=sum(t.ab_loudness is not None for t in tracks),
            with_onset_rate=sum(t.onset_rate is not None for t in tracks),
        )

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

    @app.post("/api/sessions/{session_id}/actions")
    def update_session(session_id: str, command: Action) -> Session:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            session = load(connection, session_id)
            if session.revision != command.revision:
                raise HTTPException(409, "La sesión cambió. Vuelve a intentar la acción.")
            try:
                apply(session, command)
            except ValueError as error:
                raise HTTPException(422, str(error)) from error
            if session_id in transient or any(track.spotify_uri for track in session.tracks):
                transient[session_id] = session
                connection.execute("DELETE FROM sessions WHERE id=?", (session_id,))
                connection.execute("DELETE FROM ratings WHERE session=?", (session_id,))
                return session
            connection.execute(
                "UPDATE sessions SET state=? WHERE id=?", (session.model_dump_json(), session.id)
            )
        return session

    @app.post("/api/sessions/{session_id}/ratings")
    def rate(session_id: str, rating: Rating) -> Rating:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            session = load(connection, session_id)
            heard = {event.id for event in session.history} | {session.current_id}
            if rating.occurrence_id not in heard or not (rating.song or rating.placement):
                raise HTTPException(422, "Selecciona una valoración de una pista escuchada.")
            # Spotify-derived context is not part of this independent evaluation.
            if any(track.spotify_uri for track in session.tracks):
                raise HTTPException(
                    422, "Las valoraciones están disponibles en el catálogo independiente."
                )
            connection.execute(
                "INSERT INTO ratings VALUES (?, ?, ?, ?) ON CONFLICT(session, occurrence) DO UPDATE SET "
                "song=coalesce(excluded.song, ratings.song), placement=coalesce(excluded.placement, ratings.placement)",
                (session_id, rating.occurrence_id, rating.song, rating.placement),
            )
        return rating

    @app.delete("/api/sessions/{session_id}", status_code=204)
    def discard_session(session_id: str) -> None:
        with transient_lock, closing(sqlite3.connect(db_path)) as connection, connection:
            transient.pop(session_id, None)
            connection.execute("DELETE FROM sessions WHERE id=?", (session_id,))
            connection.execute("DELETE FROM ratings WHERE session=?", (session_id,))

    def purge_spotify_sessions() -> None:
        with transient_lock:
            transient.clear()

    app.include_router(spotify_router(DATA, purge_spotify_sessions))
    app.include_router(mobile_router(db_path))

    media = DATA / "media"
    if media.is_dir():
        app.mount("/media", StaticFiles(directory=media), name="media")
    frontend = ROOT / "client" / "dist"
    if frontend.is_dir():
        app.mount("/", StaticFiles(directory=frontend, html=True), name="client")
    return app


app = create_app()
