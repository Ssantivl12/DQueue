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
from pydantic import BaseModel, ConfigDict, Field

from . import mobile_auth, mobile_feedback, mobile_research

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

    # Single-user development mode. Never fall back to it in a managed deployment.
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
