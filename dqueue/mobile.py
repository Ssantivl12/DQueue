"""Receive local events and account-specific catalog fingerprints. No audio."""

import hashlib
import os
import re
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import mobile_auth, mobile_feedback, mobile_research

Key = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
TrackNumber = Annotated[int, Field(ge=1, le=100000)]
Score = Annotated[int, Field(ge=1, le=5)]


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: Key
    session: Key
    pass_number: int = Field(ge=1, le=2**31)
    revision: int = Field(ge=0, le=2**53 - 1)
    kind: Literal[
        "play",
        "started",
        "skip",
        "finish",
        "queue",
        "direction",
        "language",
        "restart",
        "label",
        "ambience",
        "song",
        "placement",
        "review",
        "song_fit",
        "previous",
        "shuffle",
        "unqueue",
        "pause",
        "resume",
        "replay",
        "remote_next",
        "remote_previous",
        "remote_queue",
        "feeling",
        "reset_feeling",
        "seek",
        "repeat",
        "volume",
        "take_control",
    ]
    direction: Literal["seguir", "calma", "energia"]
    language: str | None = Field(default=None, pattern=r"^[a-z]{2}$")
    track: TrackNumber | None = None
    current: TrackNumber | None = None
    automatic: int = Field(ge=0, le=2**53 - 1)
    energy: Literal["auto", "calma", "energia"] | None = None
    ambiences: list[Annotated[str, Field(max_length=50)]] | None = Field(None, max_length=12)
    rating: Literal["like", "dislike"] | None = None
    satisfaction: Score | None = None
    effort: Score | None = None
    corrections: int | None = Field(default=None, ge=0, le=2**53 - 1)
    comment: str | None = Field(default=None, max_length=2000)
    # Occurrence numbers belong to this session, never to a provider's catalogue.
    surface: Literal["android", "web", "local"] | None = None
    occurred_at: int | None = Field(default=None, ge=1, le=2**53 - 1)
    previous: TrackNumber | None = None
    # Account-scoped fingerprints let a decision survive playlist reordering.
    # Never accept a public track URI or title here.
    current_key: mobile_research.Fingerprint | None = None
    track_key: mobile_research.Fingerprint | None = None
    source_key: mobile_research.Fingerprint | None = None
    planned_keys: list[mobile_research.Fingerprint] | None = Field(default=None, max_length=8)
    track_ms: int | None = Field(default=None, gt=0, le=2**53 - 1)
    end_signal: Literal["player", "transition"] | None = None
    planned: list[TrackNumber] | None = Field(default=None, max_length=8)
    manual: int | None = Field(default=None, ge=0, le=100000)
    outcome: Literal["applied", "sent", "partial", "failed"] | None = None
    algorithm: Literal["phone-v2"] | None = None
    phase: Literal["intent", "result"] | None = None
    attempt: Key | None = None
    requested_direction: Literal["seguir", "calma", "energia"] | None = None
    requested_energy: Literal["auto", "calma", "energia"] | None = None
    requested_ambiences: list[Annotated[str, Field(max_length=50)]] | None = Field(None, max_length=12)
    position_ms: int | None = Field(default=None, ge=0, le=2**53 - 1)
    duration_ms: int | None = Field(default=None, gt=0, le=2**53 - 1)
    volume: float | None = Field(default=None, ge=0, le=1)
    repeat_mode: Literal["off", "all", "one"] | None = None

    @model_validator(mode="after")
    def validate_action(self):
        if self.planned_keys is not None and len(self.planned_keys) != len(self.planned or []):
            raise ValueError("Cada huella debe corresponder a una posición.")
        if self.end_signal is not None and self.kind != "finish":
            raise ValueError("La señal de final pertenece a una pista terminada.")
        if self.kind == "started" and (
            self.phase is not None or self.outcome != "applied"
            or self.track is None or self.current != self.track
        ):
            raise ValueError("El inicio observado debe identificar la pista en reproducción.")
        if (self.phase is None) != (self.attempt is None):
            raise ValueError("Fase e intento deben aparecer juntos.")
        if self.phase == "intent" and self.outcome is not None:
            raise ValueError("Una intención no es un resultado.")
        if self.phase == "result" and self.outcome is None:
            raise ValueError("Falta el resultado del intento.")
        if self.kind in {"skip", "remote_next"}:
            if (self.position_ms is None) != (self.duration_ms is None):
                raise ValueError("Posición y duración deben aparecer juntas.")
            if self.position_ms is not None and self.position_ms > self.duration_ms:
                raise ValueError("La posición supera la duración.")
        elif self.duration_ms is not None or (self.position_ms is not None and self.kind != "seek"):
            raise ValueError("Medición incompatible con la acción.")
        if self.revision == 0 and self.phase is None:
            raise ValueError("Revisión inválida.")
        if self.kind == "song_fit" and (self.track is None or self.phase is not None or self.outcome != "applied"):
            raise ValueError("La valoración de canción necesita una pista y un resultado aplicado.")
        if self.kind == "review":
            if self.satisfaction is None or self.effort is None:
                raise ValueError("Valoración de sesión incompleta.")
            if self.corrections is not None and self.corrections > self.automatic:
                raise ValueError("Más correcciones que selecciones automáticas.")
        elif any(x is not None for x in (self.satisfaction, self.effort, self.corrections, self.comment)):
            raise ValueError("La valoración pertenece a una sesión.")
        if self.planned and (
            len(set(self.planned)) != len(self.planned) or self.current in self.planned
        ):
            raise ValueError("La ventana de la cola repite una posición.")
        return self


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[Event] = Field(min_length=1, max_length=100)


def _accounts(database: Path) -> dict[bytes, Path]:
    """Use only operator-assigned identities. Never accept a database or user from the phone."""
    directory = os.getenv("DQUEUE_SYNC_USERS")
    if directory is not None:
        root = Path(directory)
        if not directory or not root.is_dir():
            raise ValueError("Invalid sync directory")
        accounts = {}
        for file in root.glob("*.sha256"):
            if file.is_symlink() or not re.fullmatch(r"mobile|[a-f0-9]{32}", file.stem):
                raise ValueError("Invalid account file")
            digest = file.read_text(encoding="ascii").strip()
            if not re.fullmatch(r"[a-f0-9]{64}", digest):
                raise ValueError("Invalid key digest")
            key = bytes.fromhex(digest)
            if key in accounts or key == hashlib.sha256(b"").digest():
                raise ValueError("Duplicate or empty credential")
            target = database.with_name(file.stem + ".sqlite3")
            if target.is_symlink() or (target.exists() and target.stat().st_nlink != 1):
                raise ValueError("Invalid sync database")
            accounts[key] = target
        return accounts

    token = os.getenv("DQUEUE_SYNC_TOKEN", "")
    return {hashlib.sha256(token.encode()).digest(): database} if token else {}


def mobile_router(database: Path) -> APIRouter:
    router = APIRouter()
    client = os.environ.get("DQUEUE_MOBILE_CLIENT_ID")
    accounts = _accounts(database) if client is None else {}

    def legacy(request: Request) -> Path:
        if not accounts:
            raise HTTPException(503, "Sincronización desactivada.")
        headers = request.headers.getlist("authorization")
        if len(headers) == 1 and headers[0].startswith("Bearer "):
            digest = hashlib.sha256(headers[0][7:].encode()).digest()
            for key, path in accounts.items():
                if secrets.compare_digest(key, digest):
                    return path
        raise HTTPException(401, "Clave de sincronización inválida.")

    authenticate = legacy
    if client is not None:
        pepper = Path(os.environ["DQUEUE_MOBILE_PEPPER_FILE"]).read_bytes()
        authenticate = mobile_auth.attach(router, database, client, pepper)
        mobile_research.attach(router, authenticate)
        mobile_feedback.attach(router, authenticate)

    @router.post("/api/mobile/events")
    def receive(batch: Batch, target: Annotated[Path, Depends(authenticate)]) -> dict:
        with closing(sqlite3.connect(target)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS mobile_events (
                id TEXT PRIMARY KEY, session TEXT NOT NULL, revision INTEGER NOT NULL,
                payload TEXT NOT NULL, received_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""")
            db.execute(
                "CREATE INDEX IF NOT EXISTS event_history ON mobile_events(session,revision)"
            )
            for event in batch.events:
                payload = event.model_dump_json(exclude_none=True)
                result = db.execute(
                    "INSERT INTO mobile_events(id,session,revision,payload) VALUES (?,?,?,?) "
                    "ON CONFLICT(id) DO NOTHING",
                    (event.id, event.session, event.revision, payload),
                )
                if not result.rowcount:
                    saved = db.execute(
                        "SELECT payload FROM mobile_events WHERE id=?", (event.id,)
                    ).fetchone()
                    if saved[0] != payload:
                        raise HTTPException(409, "Identificador de evento en conflicto.")
        return {"accepted": [event.id for event in batch.events]}

    return router


def create_app(database: Path | None = None) -> FastAPI:
    """Serve only the phone receiver, independently of the desktop catalog."""
    path = database or Path(os.environ["DQUEUE_DB"])
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1:8000"],
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "Authorization"],
    )
    app.include_router(mobile_router(path))

    @app.get("/")
    def health():
        return {"service": "DQueue", "status": "ok"}

    return app
