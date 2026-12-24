"""Receive opt-in offline events from the user's phone. No audio or Spotify data."""

import os
import secrets
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field

Key = Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
TrackNumber = Annotated[int, Field(ge=1, le=10000)]
Score = Annotated[int, Field(ge=1, le=5)]


class Event(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: Key
    session: Key
    pass_number: int = Field(ge=1)
    revision: int = Field(ge=1)
    kind: Literal[
        "play",
        "skip",
        "finish",
        "queue",
        "direction",
        "restart",
        "label",
        "ambience",
        "song",
        "placement",
        "review",
    ]
    direction: Literal["seguir", "calma", "energia"]
    track: TrackNumber | None = None
    current: TrackNumber | None = None
    automatic: int = Field(ge=0, le=10000)
    energy: Literal["auto", "calma", "energia"] | None = None
    ambiences: list[Annotated[str, Field(max_length=50)]] | None = Field(None, max_length=12)
    rating: Literal["like", "dislike"] | None = None
    satisfaction: Score | None = None
    effort: Score | None = None
    corrections: int | None = Field(default=None, ge=0, le=10000)


class Batch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[Event] = Field(min_length=1, max_length=100)


def mobile_router(database: Path) -> APIRouter:
    router = APIRouter()
    token = os.getenv("DQUEUE_SYNC_TOKEN", "")

    @router.post("/api/mobile/events")
    def receive(batch: Batch, authorization: str = Header(default="")) -> dict:
        if not token:
            raise HTTPException(503, "Sincronización desactivada.")
        if not secrets.compare_digest(authorization.encode(), f"Bearer {token}".encode()):
            raise HTTPException(401, "Clave de sincronización inválida.")
        with closing(sqlite3.connect(database)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS mobile_events (
                id TEXT PRIMARY KEY, session TEXT NOT NULL, revision INTEGER NOT NULL,
                payload TEXT NOT NULL, received_at TEXT DEFAULT CURRENT_TIMESTAMP
            )""")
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
        allow_methods=["POST"],
        allow_headers=["Content-Type", "Authorization"],
    )
    app.include_router(mobile_router(path))

    @app.get("/")
    def health():
        return {"service": "DQueue", "status": "ok"}

    return app
