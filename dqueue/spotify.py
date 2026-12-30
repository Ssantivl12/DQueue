"""Optional Spotify controls for the single-user loopback web app."""

import base64
import hashlib
import json
import os
import re
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from threading import RLock
from typing import Literal
from urllib.parse import parse_qs, urlencode, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, Field

from .catalog import read_features
from .sequence import Track

COOKIE = "dqueue_spotify"
STATE = "dqueue_spotify_state"
TOKEN_ENDPOINT = "https://accounts.spotify.com/api/token"
API_ROOT = "https://api.spotify.com/v1"
ID = re.compile(r"[A-Za-z0-9]{22}")


@dataclass
class Connection:
    access: str
    refresh: str
    expires: float
    lock: RLock = field(default_factory=RLock)


class PlayRequest(BaseModel):
    uris: list[str] = Field(min_length=1, max_length=40)
    position_ms: int | None = Field(default=None, ge=0)
    device_id: str | None = Field(default=None, min_length=1, max_length=256)


class PlayerCommand(BaseModel):
    action: Literal["pause", "resume", "next", "previous", "queue"]
    device_id: str | None = Field(default=None, min_length=1, max_length=256)
    uri: str | None = Field(default=None, pattern=r"^spotify:track:[A-Za-z0-9]{22}$")


class PlaylistReference(BaseModel):
    id: str
    name: str


class ImportedPlaylist(BaseModel):
    title: str
    tracks: list[Track]
    unavailable: int


def _items(client: httpx.Client, path: str, *, limit: int = 50, first_page: dict | None = None):
    offset = 0
    page = first_page
    while True:
        if page is None:
            response = client.get(f"{API_ROOT}/{path}", params={"limit": limit, "offset": offset})
            _check(response)
            page = response.json()
        entries = page.get("items") if isinstance(page, dict) else None
        if not isinstance(entries, list) or page.get("offset", offset) != offset:
            raise HTTPException(502, "Spotify devolvió una página de biblioteca incompleta.")
        yield from entries
        next_page = page.get("next")
        if next_page is None:
            return
        offset += len(entries)
        # Only use the cursor from Spotify. Keep the bearer token on the original endpoint.
        if not isinstance(next_page, str) or not entries:
            raise HTTPException(502, "Spotify interrumpió la paginación de la biblioteca.")
        try:
            next_offset = parse_qs(urlparse(next_page).query).get("offset")
        except ValueError as error:
            raise HTTPException(502, "Spotify interrumpió la paginación de la biblioteca.") from error
        if next_offset != [str(offset)]:
            raise HTTPException(502, "Spotify interrumpió la paginación de la biblioteca.")
        page = None


def _check(response: httpx.Response) -> None:
    if response.is_success:
        return
    messages = {
        401: "Vuelve a conectar tu cuenta de Spotify.",
        403: "Spotify rechazó el acceso. Revisa Premium, los permisos y la cuenta autorizada.",
        404: "Spotify no encuentra la playlist o el reproductor. Abre Spotify y elige un dispositivo.",
        429: "Spotify limitó temporalmente las solicitudes. Inténtalo más tarde.",
    }
    message = messages.get(response.status_code, "Spotify no pudo completar la solicitud.")
    retry_after = None
    if response.status_code == 429:
        retry_after = response.headers.get("Retry-After")
        try:
            body = response.json()
        except ValueError:
            body = {}
        error = body.get("error") if isinstance(body, dict) else None
        if isinstance(error, dict) and error.get("reason") == "QUOTA_EXCEEDED":
            message = "Spotify agotó la cuota de esta función. Inténtalo más tarde."
    raise HTTPException(
        response.status_code if response.status_code in messages else 502,
        message,
        headers={"Retry-After": retry_after} if retry_after else None,
    )


def _track_data(item: dict) -> dict:
    return item.get("item") or item.get("track") or {}


def _import_track(item: dict, catalog: dict[str, Track] | None) -> Track | None:
    track = _track_data(item)
    if not isinstance(track, dict) or track.get("type") != "track" or not track.get("uri"):
        return None
    if (
        item.get("is_local")
        or track.get("is_local")
        or track.get("is_playable") is False
        or not track["uri"].startswith("spotify:track:")
        or not ID.fullmatch(track["uri"][14:])
    ):
        return None
    isrc = (track.get("external_ids") or {}).get("isrc")
    duration = track.get("duration_ms")
    metadata = catalog.get(isrc) if catalog and isrc else None
    recording_id = metadata.recording_id if metadata else None
    # Web matches the recording in the browser using the same index as Android.
    if catalog is None and isinstance(isrc, str) and len(isrc) <= 100:
        recording_id = isrc
    return Track(
        title=track.get("name") or "Pista sin título",
        artist=", ".join(entry["name"] for entry in track.get("artists", []))
        or "Artista desconocido",
        spotify_uri=track["uri"],
        seconds=duration // 1000 if isinstance(duration, int) and duration >= 1000 else None,
        recording_id=recording_id,
        tags=metadata.tags if metadata else [],
        styles=metadata.styles if metadata else [],
        tempo=metadata.tempo if metadata else None,
        loudness=metadata.loudness if metadata else None,
        ab_loudness=metadata.ab_loudness if metadata else None,
        onset_rate=metadata.onset_rate if metadata else None,
        source_url=metadata.source_url if metadata else None,
    )


def _desktop_catalog(data: Path, entries: list[dict | None]) -> dict[str, Track]:
    catalog: dict[str, Track] = {}
    path = data / "private" / "enriched.json"
    if path.is_file():
        for row in json.loads(path.read_text(encoding="utf-8"))["tracks"]:
            item = Track.model_validate(row)
            if item.recording_id:
                catalog[item.recording_id] = item
    keys = {
        isrc
        for entry in entries
        if entry
        if (isrc := (_track_data(entry).get("external_ids") or {}).get("isrc"))
    }
    for code, features in read_features(isrcs=keys - set(catalog)).items():
        catalog[code] = Track(title="Recording", artist="Artist", **features)
    return catalog


def _library_playlist(data: Path | None, title: str, entries: list[dict | None]) -> ImportedPlaylist:
    catalog = _desktop_catalog(data, entries) if data is not None else None
    tracks = [track for entry in entries if entry and (track := _import_track(entry, catalog))]
    return ImportedPlaylist(title=title, tracks=tracks, unavailable=len(entries) - len(tracks))


def spotify_router(
    data: Path | None = None, purge_sessions: Callable[[], None] | None = None
) -> APIRouter:
    router = APIRouter(prefix="/api/spotify", tags=["Spotify"])
    client_id = os.getenv("DQUEUE_SPOTIFY_CLIENT_ID", "")
    redirect = os.getenv("DQUEUE_SPOTIFY_REDIRECT", "http://127.0.0.1:8000/api/spotify/callback")
    url = urlparse(redirect)
    if client_id and (
        url.scheme != "http"
        or url.hostname != "127.0.0.1"
        or url.path != "/api/spotify/callback"
        or url.query
        or url.fragment
    ):
        raise RuntimeError("Use a registered HTTP loopback redirect on 127.0.0.1.")
    origin = f"{url.scheme}://{url.netloc}"
    pending: dict[str, tuple[str, float]] = {}
    connections: dict[str, Connection] = {}
    lock = RLock()

    def require_local(request: Request) -> None:
        if not client_id:
            raise HTTPException(503, "Configura DQUEUE_SPOTIFY_CLIENT_ID para conectar Spotify.")
        if request.headers.get("host") != url.netloc or (
            request.headers.get("origin") not in (None, origin)
        ):
            raise HTTPException(403, "Conecta Spotify desde la URL local indicada en el README.")

    def connection(request: Request) -> Connection:
        require_local(request)
        identifier = request.cookies.get(COOKIE, "")
        with lock:
            result = connections.get(identifier)
        if result is None:
            raise HTTPException(401, "Conecta tu cuenta de Spotify.")
        with result.lock:
            if result.expires <= time.monotonic() + 30:
                payload = token({"grant_type": "refresh_token", "refresh_token": result.refresh})
                result.access = payload["access_token"]
                result.refresh = payload.get("refresh_token", result.refresh)
                result.expires = time.monotonic() + payload["expires_in"]
        return result

    def token(body: dict) -> dict:
        with httpx.Client(timeout=12) as client:
            response = client.post(TOKEN_ENDPOINT, data={**body, "client_id": client_id})
        _check(response)
        return response.json()

    @router.get("/status")
    def status(request: Request) -> dict[str, bool]:
        usable = bool(client_id) and request.headers.get("host") == url.netloc
        with lock:
            connected = usable and request.cookies.get(COOKIE, "") in connections
        return {"enabled": usable, "connected": connected}

    @router.get("/connect")
    def connect(request: Request) -> RedirectResponse:
        require_local(request)
        state, verifier = secrets.token_urlsafe(32), secrets.token_urlsafe(64)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        with lock:
            now = time.monotonic()
            for key, (_, expires) in list(pending.items()):
                if expires < now:
                    pending.pop(key)
            pending[state] = (verifier, now + 600)
        query = urlencode(
            {
                "response_type": "code",
                "client_id": client_id,
                "state": state,
                "redirect_uri": redirect,
                "code_challenge_method": "S256",
                "code_challenge": challenge,
                "scope": (
                    "playlist-read-private playlist-read-collaborative user-library-read "
                    "user-modify-playback-state"
                    + (
                        " user-read-playback-state streaming user-read-email user-read-private"
                        if data is None else ""
                    )
                ),
            }
        )
        response = RedirectResponse(f"https://accounts.spotify.com/authorize?{query}", 303)
        response.set_cookie(STATE, state, max_age=600, httponly=True, samesite="lax")
        return response

    @router.get("/callback")
    def callback(request: Request, state: str = "", code: str = "") -> RedirectResponse:
        require_local(request)
        if not state or state != request.cookies.get(STATE) or not code:
            raise HTTPException(400, "La autorización de Spotify se canceló o caducó.")
        with lock:
            challenge = pending.pop(state, None)
        if challenge is None or challenge[1] < time.monotonic():
            raise HTTPException(400, "La autorización de Spotify caducó.")
        payload = token(
            {
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect,
                "code_verifier": challenge[0],
            }
        )
        identifier = secrets.token_urlsafe(32)
        with lock:
            connections.pop(request.cookies.get(COOKIE, ""), None)
            connections[identifier] = Connection(
                payload["access_token"],
                payload["refresh_token"],
                time.monotonic() + payload["expires_in"],
            )
        response = RedirectResponse("/", 303)
        response.delete_cookie(STATE)
        response.set_cookie(COOKIE, identifier, httponly=True, samesite="strict")
        return response

    if data is None:
        @router.post("/player-token")
        def player_token(request: Request) -> JSONResponse:
            if request.headers.get("origin") != origin:
                raise HTTPException(403, "Abre DQueue desde el servidor local.")
            return JSONResponse(
                {"access_token": connection(request).access},
                headers={"Cache-Control": "no-store"},
            )

    @router.post("/disconnect")
    def disconnect(request: Request) -> Response:
        require_local(request)
        with lock:
            connections.pop(request.cookies.get(COOKIE, ""), None)
        if purge_sessions:
            purge_sessions()
        response = Response(status_code=204)
        response.delete_cookie(COOKIE)
        return response

    @router.get("/playlists")
    def playlists(request: Request) -> list[PlaylistReference]:
        access = connection(request).access
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=12) as client:
            return [
                PlaylistReference(id=item["id"], name=item["name"])
                for item in _items(client, "me/playlists")
                if item
            ]

    @router.get("/saved")
    def saved(request: Request) -> ImportedPlaylist:
        access = connection(request).access
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=12) as client:
            entries = list(_items(client, "me/tracks"))
        return _library_playlist(data, "Tus canciones guardadas", entries)

    @router.get("/playlists/{playlist_id}")
    def playlist(request: Request, playlist_id: str) -> ImportedPlaylist:
        access = connection(request).access
        if not ID.fullmatch(playlist_id):
            raise HTTPException(422, "Identificador de playlist inválido.")
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=12) as client:
            path = f"playlists/{playlist_id}"
            response = client.get(
                f"{API_ROOT}/{path}",
                params={"fields": "name,items(items,next,offset)"},
            )
            _check(response)
            details = response.json()
            first_page = details.get("items") or details.get("tracks")
            if (
                not isinstance(first_page, dict) or "items" not in first_page or "next" not in first_page
            ):
                first_page = None
            entries = list(_items(client, f"{path}/items", limit=100, first_page=first_page))
        result = _library_playlist(data, details["name"], entries)
        if not result.tracks:
            raise HTTPException(422, "Spotify no devolvió pistas reproducibles en esa playlist.")
        return result

    @router.post("/control")
    def control(request: Request, command: PlayerCommand) -> dict[str, bool]:
        access = connection(request).access
        if (command.action == "queue") != (command.uri is not None):
            raise HTTPException(422, "Solo añadir a la cola requiere una pista.")
        endpoint = "play" if command.action == "resume" else command.action
        method = "PUT" if endpoint in {"play", "pause"} else "POST"
        params = command.model_dump(exclude_none=True, exclude={"action"})
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=12) as client:
            _check(client.request(method, f"{API_ROOT}/me/player/{endpoint}", params=params))
        return {"sent": True}

    @router.get("/playback")
    def playback(request: Request) -> dict:
        access = connection(request).access
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=8) as client:
            result = client.get(f"{API_ROOT}/me/player")
            _check(result)
        state = result.json() if result.status_code == 200 else {}
        return {
            "uri": (state.get("item") or {}).get("uri"),
            "playing": bool(state.get("is_playing")),
            "position": state.get("progress_ms"),
        }

    @router.post("/play")
    def play(request: Request, selection: PlayRequest) -> dict[str, bool]:
        access = connection(request).access
        if any(
            not uri.startswith("spotify:track:") or not ID.fullmatch(uri[14:])
            for uri in selection.uris
        ):
            raise HTTPException(422, "La selección contiene una pista inválida.")
        with httpx.Client(headers={"Authorization": f"Bearer {access}"}, timeout=12) as client:
            if data is None and not selection.device_id:
                raise HTTPException(422, "Falta el reproductor de esta pestaña.")
            params = {"device_id": selection.device_id} if selection.device_id else None
            payload = selection.model_dump(exclude_none=True, exclude={"device_id"})
            result = client.put(f"{API_ROOT}/me/player/play", params=params, json=payload)
            if result.status_code == 404 and selection.device_id:
                raise HTTPException(404, "Spotify perdió la conexión con esta pestaña. Reintenta.")
            _check(result)
        return {"sent": True}

    return router
