"""Spotify PKCE. Android uses its vault, hosted browsers use a revocable grant."""

import hashlib
import hmac
import re
import secrets
import time
from pathlib import Path
from threading import Lock

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from .web_sessions import COOKIE, WebSessions, browser_key

CALLBACK = "dev.dqueue.app.spotify://callback"
WEB_CALLBACK = "https://dqueue.salguerosantiago.dev/web/"


def _post(data: dict) -> httpx.Response:
    return httpx.post(
        "https://accounts.spotify.com/api/token", data=data, timeout=8, trust_env=False
    )


def _profile(access: str) -> httpx.Response:
    return httpx.get(
        "https://api.spotify.com/v1/me",
        headers={"Authorization": "Bearer " + access},
        timeout=8,
        trust_env=False,
    )


def _json(response: httpx.Response) -> dict:
    if response.status_code in (400, 401, 403):
        raise HTTPException(403 if response.status_code == 403 else 401, "Reautoriza Spotify.")
    if response.status_code == 429:
        raise HTTPException(429, "Intenta de nuevo más tarde.")
    if response.status_code != 200:
        raise HTTPException(502, "Spotify no disponible.")
    value = response.json()
    if not isinstance(value, dict):
        raise TypeError
    return value


def attach(router: APIRouter, database: Path, client: str, pepper: bytes):
    if not re.fullmatch("[a-zA-Z0-9]{32}", client) or len(pepper) < 32:
        raise ValueError("Invalid Spotify configuration")
    sessions: dict[bytes, tuple[float, Path, bytes | None]] = {}
    browsers = WebSessions(database, pepper)
    lock = Lock()

    def revoke_browser(key, *, replaced=False):
        if key is not None:
            if not replaced:
                browsers.revoke(key)
            with lock:
                for token in [t for t, entry in sessions.items() if entry[2] == key]:
                    del sessions[token]

    def identify(request: Request, revoke: bool = False) -> Path:
        headers = request.headers.getlist("authorization")
        if len(headers) == 1 and headers[0].startswith("Bearer "):
            key = hashlib.sha256(headers[0][7:].encode()).digest()
            with lock:
                entry = sessions.pop(key, None) if revoke else sessions.get(key)
            if entry and entry[0] > time.monotonic():
                return entry[1]
        raise HTTPException(401, "Sesión caducada.")

    def authenticate(request: Request) -> Path:
        return identify(request)

    @router.get("/api/mobile/config")
    def config():
        return {"client_id": client}

    @router.post("/api/mobile/logout", status_code=204)
    def logout(request: Request, response: Response):
        if "x-dqueue-web" in request.headers:
            key = browser_key(request)
            with browsers.lock(key):
                revoke_browser(key)
            response.delete_cookie(COOKIE, path="/", secure=True, httponly=True, samesite="strict")
            response.headers["Cache-Control"] = "no-store"
            return
        identify(request, revoke=True)

    @router.post("/api/mobile/session")
    def session(body: dict, request: Request, response: Response):
        response.headers["Cache-Control"] = "no-store"
        if body.get("platform") != "web":
            return exchange(body, response)
        key = browser_key(request)
        with browsers.lock(key):
            body.pop("platform")
            if not body:
                try:
                    owner, refresh, expires = browsers.read(key)
                    return exchange({"refresh_token": refresh}, response, True, key, owner, expires)
                except HTTPException as exc:
                    if exc.status_code in (401, 403):
                        revoke_browser(key)
                    raise
            if set(body) != {"code", "code_verifier"}:
                raise HTTPException(400, "Solicitud web inválida.")
            return exchange(body, response, True, key)

    def exchange(body, response, web=False, browser=None, expected=None, expires=None):
        callback = WEB_CALLBACK if web else CALLBACK
        if set(body) == {"code", "code_verifier"}:
            if not isinstance(body["code_verifier"], str) or not re.fullmatch(
                r"[a-zA-Z0-9_.~-]{43,128}", body["code_verifier"]
            ):
                raise HTTPException(400, "Verificador inválido.")
            grant = {"grant_type": "authorization_code", "redirect_uri": callback}
        elif set(body) == {"refresh_token"}:
            grant = {"grant_type": "refresh_token"}
        else:
            raise HTTPException(400, "Solicitud inválida.")
        if not all(isinstance(v, str) and 0 < len(v) <= 8192 for v in body.values()):
            raise HTTPException(400, "Solicitud inválida.")
        try:
            tokens = _json(_post({**body, **grant, "client_id": client}))
            access = tokens["access_token"]
            refresh = tokens.get("refresh_token") or body.get("refresh_token")
            ttl = min(3600, int(tokens["expires_in"]))
            if not all(isinstance(v, str) and v for v in (access, refresh)) or ttl <= 0:
                raise ValueError
            # Spotify may rotate the refresh token even if the next profile
            # lookup times out. Keep the original account binding and deadline.
            if expected is not None and refresh != body["refresh_token"]:
                browsers.save(response, browser, expected, refresh, expires)
            profile = _json(_profile(access))
            subject = profile.get("account_id")
            if not isinstance(subject, str) or not subject.strip():
                raise HTTPException(403, "Spotify no devolvió la identidad de la cuenta.")
        except (httpx.HTTPError, KeyError, TypeError, ValueError, OverflowError):
            raise HTTPException(502, "No se pudo verificar Spotify.") from None

        owner = hmac.digest(pepper, subject.encode(), "sha256").hex()
        if expected is not None and owner != expected:
            raise HTTPException(401, "La cuenta cambió. Vuelve a conectar Spotify.")
        path = database.with_name("spotify-" + owner + ".sqlite3")
        if path.is_symlink() or (path.exists() and path.stat().st_nlink != 1):
            raise HTTPException(503, "Almacenamiento no disponible.")
        if expires is not None:
            ttl = min(ttl, expires - int(time.time()))
            if ttl <= 0:
                raise HTTPException(401, "Sesión web caducada.")
        elif web:
            prior = browser
            browser = browsers.save(response, prior, owner, refresh, None)
            revoke_browser(prior, replaced=True)
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        with lock:
            for key in [key for key, (expiry, _, _) in sessions.items() if expiry <= now]:
                del sessions[key]
            if len(sessions) >= 1024:
                raise HTTPException(503, "Intenta de nuevo más tarde.")
            sessions[hashlib.sha256(token.encode()).digest()] = (now + ttl, path, browser)
        return {
            "owner": owner,
            "library_key": hmac.digest(pepper, b"library-v1:" + owner.encode(), "sha256").hex(),
            "name": profile.get("display_name") or "Spotify",
            "access_token": access,
            "can_read_player": "user-read-playback-state" in str(tokens.get("scope", "")).split(),
            "listening_details": True,
            "review_comments": True,
            "song_fit": True,
            "queue_language": True,
            **({} if web else {"refresh_token": refresh}),
            "expires_in": ttl,
            "sync_token": token,
        }

    return authenticate
