"""Read-only playback of the music folder configured for this instance."""

import os
import re
from hashlib import sha256
from ipaddress import ip_address
from math import ceil, isfinite
from pathlib import Path
from threading import RLock
from uuid import UUID

import mutagen
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse
from mutagen.id3 import ID3
from pydantic import BaseModel

from .catalog import ISRC
from .sequence import Track

AUDIO_TYPES = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
}
MAX_TRACKS = 10_000


class LocalPlaylist(BaseModel):
    title: str = "Música local"
    tracks: list[Track]
    unavailable: int = 0


def _unique(values: list[str]) -> str | None:
    distinct = {value.strip() for value in values if value.strip()}
    return distinct.pop() if len(distinct) == 1 else None


def _admitted(path: Path, root: Path) -> bool:
    try:
        return path.is_relative_to(root) and path.resolve(strict=True) == path
    except (OSError, RuntimeError):
        return False


def _file_id(path: Path) -> str:
    stat = path.stat()
    fingerprint = os.fsencode(path) + f"\0{stat.st_size}\0{stat.st_mtime_ns}".encode()
    return sha256(fingerprint).hexdigest()


def _read_track(path: Path, identifier: str) -> Track:
    audio = mutagen.File(path, easy=True)
    duration = getattr(getattr(audio, "info", None), "length", None)
    if duration is None or not isfinite(duration) or duration <= 0:
        raise ValueError("Invalid audio duration.")
    tags = audio.tags or {}
    if isinstance(tags, ID3):
        tags = {
            **{
                key: [str(value) for frame in tags.getall(frame_key) for value in frame.text]
                for key, frame_key in (
                    ("title", "TIT2"),
                    ("artist", "TPE1"),
                    ("genre", "TCON"),
                    ("isrc", "TSRC"),
                )
            },
            "musicbrainz_trackid": [
                frame.data.decode("ascii", errors="replace")
                for frame in tags.getall("UFID")
                if frame.owner == "http://musicbrainz.org"
            ],
        }
    mbids = []
    for value in tags.get("musicbrainz_trackid", []):
        try:
            mbids.append(str(UUID(value.strip())))
        except ValueError:
            continue
    isrcs = [re.sub(r"[\s-]", "", value).upper() for value in tags.get("isrc", [])]
    recording_id = _unique(mbids) or _unique([code for code in isrcs if ISRC.fullmatch(code)])
    title = next((value.strip() for value in tags.get("title", []) if value.strip()), path.stem)
    artist = ", ".join(
        dict.fromkeys(value.strip() for value in tags.get("artist", []) if value.strip())
    )
    styles = list(
        dict.fromkeys(value.strip()[:100] for value in tags.get("genre", []) if value.strip())
    )
    return Track(
        title=(title or "Pista sin título")[:300],
        artist=(artist or "Artista desconocido")[:300],
        recording_id=recording_id or f"local:{identifier}",
        styles=styles[:32],
        audio_url=f"/api/local/media/{identifier}",
        seconds=ceil(duration),
    )


def _scan(root: Path) -> tuple[LocalPlaylist, dict[str, Path]]:
    tracks = []
    paths = {}
    unavailable = 0
    for folder, directories, files in os.walk(root):
        parent = Path(folder)
        directories[:] = sorted(name for name in directories if _admitted(parent / name, root))
        for filename in sorted(files, key=str.casefold):
            path = parent / filename
            if path.suffix.lower() not in AUDIO_TYPES:
                continue
            if not _admitted(path, root) or not path.is_file():
                unavailable += 1
                continue
            try:
                identifier = _file_id(path)
                track = _read_track(path, identifier)
            except (mutagen.MutagenError, OSError, ValueError):
                unavailable += 1
                continue
            if len(tracks) == MAX_TRACKS:
                raise HTTPException(422, "La carpeta supera el límite de 10.000 pistas.")
            tracks.append(track)
            paths[identifier] = path
    return LocalPlaylist(tracks=tracks, unavailable=unavailable), paths


def local_router() -> APIRouter:
    router = APIRouter(prefix="/api/local", tags=["Música local"])
    configured = os.getenv("DQUEUE_MUSIC_DIR")
    paths: dict[str, Path] | None = None
    lock = RLock()

    def checked_root(request: Request) -> Path:
        host = request.client.host if request.client else ""
        try:
            loopback = ip_address(host).is_loopback
        except ValueError:
            loopback = False
        if not loopback or request.url.hostname not in ("localhost", "127.0.0.1", "::1"):
            raise HTTPException(403, "La música local solo está disponible desde este equipo.")
        if not configured:
            raise HTTPException(503, "Configura DQUEUE_MUSIC_DIR para abrir tu música local.")
        try:
            root = Path(configured).expanduser().resolve(strict=True)
        except (OSError, RuntimeError) as exc:
            raise HTTPException(
                503, "La carpeta de música configurada no está disponible."
            ) from exc
        if not root.is_dir():
            raise HTTPException(503, "La ruta de música configurada no es una carpeta.")
        return root

    @router.get("")
    def library(request: Request) -> LocalPlaylist:
        nonlocal paths
        root = checked_root(request)
        with lock:
            result, paths = _scan(root)
        return result

    @router.get("/media/{identifier}")
    def media(request: Request, identifier: str) -> FileResponse:
        nonlocal paths
        root = checked_root(request)
        if not re.fullmatch(r"[a-f0-9]{64}", identifier):
            raise HTTPException(404, "Archivo de música no disponible.")
        with lock:
            if paths is None:
                _, paths = _scan(root)
            path = paths.get(identifier)
        try:
            valid = (
                path is not None
                and _admitted(path, root)
                and path.is_file()
                and _file_id(path) == identifier
            )
        except OSError:
            valid = False
        if not valid:
            raise HTTPException(404, "Archivo de música no disponible.")
        return FileResponse(path, media_type=AUDIO_TYPES[path.suffix.lower()])

    return router
