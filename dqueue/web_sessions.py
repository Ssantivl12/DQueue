"""Revocable grants for the hosted web client. Never store the cookie itself."""

import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Lock

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request, Response

COOKIE = "__Host-dqueue"
MAX_AGE = 30 * 86400
ORIGIN = "https://dqueue.salguerosantiago.dev"


def browser_key(request: Request) -> bytes | None:
    if request.headers.getlist("origin") != [ORIGIN] or request.headers.getlist("x-dqueue-web") != [
        "1"
    ]:
        raise HTTPException(403, "Solicitud web no autorizada.")
    raw = request.cookies.get(COOKIE, "")
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", raw):
        return hashlib.sha256(raw.encode()).digest()
    return None


class WebSessions:
    def __init__(self, database: Path, pepper: bytes):
        self.path = database.with_name("web-sessions.sqlite3")
        self.cipher = AESGCM(hmac.digest(pepper, b"dqueue:web-grant:v1", "sha256"))
        # One receiver process. Serialize refresh rotation and logout per browser,
        # without holding a SQLite transaction during requests to Spotify.
        self.locks = [Lock() for _ in range(32)]

    def lock(self, key: bytes | None):
        return self.locks[key[0] % len(self.locks)] if key else Lock()

    @contextmanager
    def connect(self):
        if self.path.is_symlink() or (self.path.exists() and self.path.stat().st_nlink != 1):
            raise HTTPException(503, "Almacenamiento de sesiones no disponible.")
        if not self.path.exists():
            self.path.touch(mode=0o600)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""CREATE TABLE IF NOT EXISTS grants (
                id BLOB PRIMARY KEY, expires INTEGER NOT NULL, sealed BLOB NOT NULL)""")
            db.execute("DELETE FROM grants WHERE expires <= ?", (int(time.time()),))
            yield db

    def read(self, key: bytes | None) -> tuple[str, str, int]:
        if key is None:
            raise HTTPException(401, "Sin sesión web.")
        with self.connect() as db:
            row = db.execute("SELECT expires,sealed FROM grants WHERE id=?", (key,)).fetchone()
        if row:
            expires, sealed = row
            try:
                data = self.cipher.decrypt(sealed[:12], sealed[12:], key + str(expires).encode())
                return data[:64].decode(), data[64:].decode(), expires
            except (InvalidTag, ValueError):
                self.revoke(key)
        raise HTTPException(401, "Sesión web caducada.")

    def save(
        self, response: Response, old: bytes | None, owner: str, refresh: str, expires: int | None
    ) -> bytes:
        raw = secrets.token_urlsafe(32) if expires is None else None
        key = hashlib.sha256(raw.encode()).digest() if raw else old
        assert key is not None
        deadline = expires or int(time.time()) + MAX_AGE
        nonce = os.urandom(12)
        sealed = nonce + self.cipher.encrypt(
            nonce, (owner + refresh).encode(), key + str(deadline).encode()
        )
        with self.connect() as db:
            if raw:
                db.execute("DELETE FROM grants WHERE id=?", (old,))
                db.execute("INSERT INTO grants VALUES (?,?,?)", (key, deadline, sealed))
            elif not db.execute("UPDATE grants SET sealed=? WHERE id=?", (sealed, key)).rowcount:
                raise HTTPException(401, "Sesión web caducada.")
        if raw:
            response.set_cookie(
                COOKIE,
                raw,
                max_age=MAX_AGE,
                path="/",
                secure=True,
                httponly=True,
                samesite="strict",
            )
        return key

    def revoke(self, key: bytes | None):
        if key is not None:
            with self.connect() as db:
                db.execute("DELETE FROM grants WHERE id=?", (key,))
