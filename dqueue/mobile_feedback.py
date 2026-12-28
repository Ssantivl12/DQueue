"""Private, explicit observations and authenticated invalidation signals."""

import asyncio
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import Field, model_validator

from . import mobile_library, mobile_queue
from .mobile_research import Fingerprint, Strict

Axis = Annotated[int, Field(ge=0, le=4)]
Tag = Literal["happy", "relaxed", "aggressive", "sad", "party", "nostalgia"]


class Observation(Strict):
    id: Annotated[str, Field(pattern=r"^[a-f0-9]{32}$")]
    key: Fingerprint
    valence: Axis | None = None
    arousal: Axis | None = None
    tags: list[Tag] = Field(default_factory=list, max_length=6)
    reset: bool = False

    @model_validator(mode="after")
    def check(self):
        if self.reset:
            if self.valence is not None or self.arousal is not None or self.tags:
                raise ValueError("El restablecimiento no admite valoraciones")
        elif self.valence is None or self.arousal is None or len(set(self.tags)) != len(self.tags):
            raise ValueError("Valoración incompleta o repetida")
        return self


Count = Annotated[int, Field(ge=0, le=100_000_000)]


class Coverage(Strict):
    measured: int = Field(gt=0, le=2**53 - 1)
    total: Count
    acoustic: Count
    full: Count
    labels: Count
    duplicates: Count
    skipped: Count
    lists: Count
    read: Count
    complete: bool

    @model_validator(mode="after")
    def consistent(self):
        if not (self.full <= self.acoustic <= self.total and self.labels <= self.total):
            raise ValueError("Recuento incoherente")
        if self.read > self.lists or (self.complete and self.read != self.lists):
            raise ValueError("Lectura parcial")
        return self


class Exchange(Strict):
    coverage: Coverage | None = None
    after: int = Field(ge=0, le=2**53 - 1)
    observations: list[Observation] = Field(max_length=100)


def exchange(target: Path, body: Exchange):
    if not body.observations and not body.coverage and not target.exists():
        return {"accepted": [], "changes": [], "more": False}, False
    changed = False
    with closing(sqlite3.connect(target)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS feeling_ids (
            rev INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, digest TEXT NOT NULL)""")
        db.execute("""CREATE TABLE IF NOT EXISTS feelings (
            key TEXT PRIMARY KEY, version INTEGER UNIQUE NOT NULL, stats TEXT NOT NULL)""")
        if body.coverage or body.observations:
            db.execute("BEGIN IMMEDIATE")
        if summary := body.coverage:
            db.execute("""CREATE TABLE IF NOT EXISTS coverage (
                complete INTEGER PRIMARY KEY, measured INTEGER, summary TEXT, received TEXT)""")
            db.execute(
                """INSERT INTO coverage VALUES (?,?,?,CURRENT_TIMESTAMP)
                ON CONFLICT(complete) DO UPDATE SET measured=excluded.measured,
                summary=excluded.summary,received=CURRENT_TIMESTAMP
                WHERE excluded.measured > coverage.measured""",
                (summary.complete, summary.measured, summary.model_dump_json()),
            )
        for vote in body.observations:
            digest = hashlib.sha256(vote.model_dump_json().encode()).hexdigest()
            prior = db.execute("SELECT digest FROM feeling_ids WHERE id=?", (vote.id,)).fetchone()
            if prior:
                if prior[0] != digest:
                    raise HTTPException(409, "Identificador de valoración en conflicto")
                continue
            version = db.execute(
                "INSERT INTO feeling_ids(id,digest) VALUES (?,?)", (vote.id, digest)
            ).lastrowid
            row = db.execute("SELECT stats FROM feelings WHERE key=?", (vote.key,)).fetchone()
            stats = json.loads(row[0]) if row and not vote.reset else None
            if not vote.reset:
                stats = stats or {"n": 0, "valence": 0, "arousal": 0, "tags": {}}
                stats["n"] += 1
                stats["valence"] += vote.valence
                stats["arousal"] += vote.arousal
                for tag in vote.tags:
                    stats["tags"][tag] = stats["tags"].get(tag, 0) + 1
            db.execute(
                "INSERT OR REPLACE INTO feelings VALUES (?,?,?)",
                (vote.key, version, json.dumps(stats)),
            )
            changed = True
        rows = db.execute(
            "SELECT version,key,stats FROM feelings WHERE version>? ORDER BY version LIMIT 251",
            (body.after,),
        ).fetchall()
        return {
            "accepted": [v.id for v in body.observations],
            "more": len(rows) > 250,
            "changes": [
                {"version": v, "key": k, "stats": json.loads(data)} for v, k, data in rows[:250]
            ],
        }, changed


class Signals:
    def __init__(self):
        self.listeners: dict[asyncio.Event, Path] = {}
        self.queue_only: set[asyncio.Event] = set()

    def notify(self, owner: Path | None = None, *, queue=False):
        for event, account in self.listeners.items():
            if owner is None or owner == account:
                if queue and not event.is_set():
                    self.queue_only.add(event)
                elif not queue:
                    self.queue_only.discard(event)
                event.set()

    async def stream(self, owner, valid):
        event = asyncio.Event()
        self.listeners[event] = owner
        try:
            yield "data: ready\n\n"
            while True:
                try:
                    await asyncio.wait_for(event.wait(), timeout=35)
                except TimeoutError:
                    pass
                if not valid():
                    return
                if event.is_set():
                    event.clear()
                    prefix = "event: queue\n" if event in self.queue_only else ""
                    self.queue_only.discard(event)
                    yield prefix + "data: refresh\n\n"
                else:
                    yield ": alive\n\n"
        finally:
            self.queue_only.discard(event)
            self.listeners.pop(event, None)


def attach(router: APIRouter, authenticate):
    signals = Signals()
    revision = mobile_library.attach(router, authenticate, signals)

    @router.post("/api/mobile/queue")
    async def queue(body: mobile_queue.Exchange, target: Annotated[Path, Depends(authenticate)]):
        reply, changed = await run_in_threadpool(mobile_queue.exchange, target, body)
        if changed:
            signals.notify(target, queue=True)
        return {**reply, "saved": revision(target)}

    @router.post("/api/mobile/feelings")
    async def save(body: Exchange, target: Annotated[Path, Depends(authenticate)]):
        reply, changed = await run_in_threadpool(exchange, target, body)
        if changed:
            signals.notify(target)
        return reply

    @router.get("/api/mobile/changes")
    async def changes(request: Request, target: Annotated[Path, Depends(authenticate)]):
        def valid():
            try:
                return authenticate(request) == target
            except HTTPException:
                return False

        return StreamingResponse(
            signals.stream(target, valid),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store, no-transform", "X-Accel-Buffering": "no"},
        )

    @router.post("/internal/catalog-published", include_in_schema=False)
    async def published(request: Request):
        if not request.client or request.client.host not in {"127.0.0.1", "::1"}:
            raise HTTPException(404)
        signals.notify()
        return Response(status_code=204)
