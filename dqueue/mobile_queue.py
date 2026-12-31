"""One versioned Spotify queue per verified account. No titles, URIs or audio."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, model_validator

from .mobile_research import Fingerprint, Strict

Index = Annotated[int, Field(ge=1, le=100_000)]
Counter = Annotated[int, Field(ge=0, le=2**53 - 1)]


class Snapshot(Strict):
    source: Fingerprint
    order: Fingerprint
    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    revision: Counter
    pass_number: int = Field(ge=1, le=2**31)
    size: Index
    current_id: Index | None
    manual_queue: list[Index] = Field(max_length=100_000)
    upcoming: list[Index] = Field(max_length=8)
    past: list[Index] = Field(max_length=100_000)
    direction: Literal["seguir", "energia", "calma"]
    language: str | None = Field(None, pattern=r"^[a-z]{2}$")
    anchor: Index | None = None
    rejected: Index | None = None
    skips: Counter = 0
    automatic: Counter = 0
    skipped: list[Index] = Field(default_factory=list, max_length=100_000)
    redirected: list[Index] = Field(default_factory=list, max_length=100_000)
    finished: list[Index] = Field(default_factory=list, max_length=100_000)
    shuffle: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")

    @model_validator(mode="after")
    def positions(self):
        ids = self.manual_queue + self.upcoming + self.past
        if self.current_id:
            ids.append(self.current_id)
        if len(ids) != len(set(ids)) or max(*ids, self.anchor or 0, self.rejected or 0) > self.size:
            raise ValueError("Cola no válida.")
        classified = self.skipped + self.redirected + self.finished
        if len(classified) != len(set(classified)) or not set(classified) <= set(self.past):
            raise ValueError("Historial incompatible con la cola.")
        return self


class Exchange(Strict):
    device: str = Field(pattern=r"^[0-9a-f]{32}$")
    action: Literal["read", "claim", "take", "release"] = "read"
    base: Counter = 0
    queue: Snapshot | None = None


def exchange(target: Path, body: Exchange):
    with closing(sqlite3.connect(target)) as db, db:
        # A status check must not compete with the event writer for a reserved lock.
        if body.action != "read" or body.queue is not None:
            db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS shared_queue (
            slot INTEGER PRIMARY KEY CHECK(slot=1), version INTEGER NOT NULL,
            payload TEXT NOT NULL, controller TEXT
        )""")
        version, text, previous = db.execute(
            "SELECT version, payload, controller FROM shared_queue WHERE slot=1"
        ).fetchone() or (0, "null", None)
        controller = previous
        if body.action == "take" or (body.action == "claim" and not previous):
            controller = body.device
        elif body.action == "release" and previous == body.device:
            controller = None
        changed = controller != previous
        accepted = controller == body.device and body.base == version
        if body.queue and accepted:
            payload = body.queue.model_dump_json(exclude_none=False)
            if text != payload:
                text = payload
                version += 1
                changed = True
        if changed:
            db.execute(
                "INSERT OR REPLACE INTO shared_queue VALUES(1,?,?,?)", (version, text, controller)
            )
        return {
            "version": version,
            "queue": json.loads(text),
            "accepted": accepted,
            "blocked": controller is not None and controller != body.device,
        }, changed
