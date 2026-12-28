"""Private account membership maps and bounded temporary playlist metadata."""

import asyncio
import sqlite3
import time
from collections import OrderedDict
from contextlib import closing
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import Field, model_validator
from starlette.concurrency import run_in_threadpool

from .mobile_research import Fingerprint, Strict

TTL = 6 * 3600
MAX_BYTES = 48 * 1024 * 1024
Encrypted = Annotated[str, Field(min_length=40, max_length=3000000, pattern=r"^[A-Za-z0-9+/]+=*$")]


class Library(Strict):
    key: Fingerprint
    saved: str | None = Field(default=None, pattern=r"^[a-f0-9]{32}$")
    data: Encrypted | None = None
    mapped: bool = False
    known: int | None = Field(default=None, ge=1)
    base: int | None = Field(default=None, ge=0)
    mapping: Encrypted | None = None

    @model_validator(mode="after")
    def consistent(self):
        if self.mapped:
            if (self.mapping is None) != (self.base is None) or (self.data and not self.mapping):
                raise ValueError("Se requiere la versión del mapa.")
        elif self.mapping or self.base is not None or self.known:
            raise ValueError("Mapa no solicitado.")
        return self


def membership(target: Path, body: Library):
    # Never persist the playlist rows. The map contains only encrypted account-
    # scoped fingerprints, timestamps and the last 100 membership changes.
    with closing(sqlite3.connect(target)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS library_maps (
            source TEXT PRIMARY KEY, version INTEGER NOT NULL, payload TEXT NOT NULL
        )""")
        if body.mapping:
            db.execute("BEGIN IMMEDIATE")
        version, payload = db.execute(
            "SELECT version, payload FROM library_maps WHERE source=?", (body.key,)
        ).fetchone() or (0, None)
        if body.mapping and version == body.base:
            db.execute(
                "INSERT OR REPLACE INTO library_maps VALUES(?,?,?)",
                (body.key, version + 1, body.mapping),
            )
            return version + 1, None, True
        return version, payload, False


def attach(router: APIRouter, authenticate, signals):
    entries: OrderedDict[tuple[Path, str, bool], tuple[float, str, int]] = OrderedDict()
    size = 0
    saved: dict[Path, tuple[str, str]] = {}

    def discard(key):
        nonlocal size
        entry = entries.pop(key, None)
        if entry:
            size -= len(entry[1])
            if saved.get(key[0], (None,))[0] == key[1]:
                del saved[key[0]]

    def expire(key):
        if key in entries and entries[key][0] <= time.monotonic():
            discard(key)

    @router.post("/api/mobile/library")
    async def library(body: Library, target: Annotated[Path, Depends(authenticate)]):
        nonlocal size
        key = (target, body.key, body.mapped)
        version = 0
        mapping = None
        if body.mapped:
            version, mapping, stored = await run_in_threadpool(membership, target, body)
            if body.mapping and not stored:
                return {"stored": False, "version": version}
        now = time.monotonic()
        expire(key)
        if body.data or body.mapping:
            current = entries.get(key)
            if current and current[2] > version:
                return {"stored": False, "version": current[2]}
            discard(key)
            if body.data:
                ttl = 4 * TTL if body.mapped else TTL
                entries[key] = (now + ttl, body.data, version)
                size += len(body.data)
                while size > MAX_BYTES or len(entries) > 2048:
                    discard(next(iter(entries)))
                if body.saved:
                    saved[target] = (body.key, body.saved)
                    signals.notify(target, queue=True)
                asyncio.get_running_loop().call_later(ttl + 1, expire, key)
            return {"stored": True, "version": version} if body.mapped else {"stored": True}
        expires, data, cached_version = entries.get(key, (now, None, 0))
        if body.mapped:
            if body.known == version:
                return {"version": version}
            if cached_version != version:
                data = None
            return {"version": version, "data": data, "mapping": None if data else mapping}
        return {"data": data, "ttl": int(expires - now)}

    def revision(target: Path):
        return saved.get(target, (None, None))[1]

    return revision
