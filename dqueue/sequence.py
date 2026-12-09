from collections.abc import Iterable
from typing import Literal

from pydantic import BaseModel, Field

Direction = Literal["seguir", "calma", "energia"]


class Track(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    artist: str = Field(min_length=1, max_length=300)
    recording_id: str | None = Field(default=None, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=32)
    tempo: float | None = Field(default=None, gt=0, le=500)
    ab_loudness: float | None = Field(default=None, ge=0, le=1)
    onset_rate: float | None = Field(default=None, ge=0)
    loudness: float | None = Field(default=None, ge=-100, le=0)
    source_url: str | None = None
    audio_url: str | None = Field(default=None, pattern=r"^/media/[a-zA-Z0-9_-]+\.mp3$")
    seconds: int | None = Field(default=None, gt=0)
    license: str | None = None
    spotify_uri: str | None = Field(default=None, pattern=r"^spotify:track:[A-Za-z0-9]{22}$")


class Occurrence(Track):
    id: int


class PlayEvent(BaseModel):
    id: int
    action: Literal["finished", "skipped", "redirected"]


class Session(BaseModel):
    id: str
    title: str
    tracks: list[Occurrence]
    current_id: int | None = None
    history: list[PlayEvent] = Field(default_factory=list)
    manual_queue: list[int] = Field(default_factory=list)
    upcoming: list[int] = Field(default_factory=list)
    direction: Direction = "seguir"
    anchor_id: int | None = None
    consecutive_skips: int = 0
    rejected_id: int | None = None
    revision: int = 0


class Action(BaseModel):
    kind: Literal["play", "skip", "finish", "queue", "add", "direction", "restart"]
    revision: int = Field(ge=0)
    id: int | None = None
    track: Track | None = None
    direction: Direction | None = None


def tags(track: Track) -> set[str]:
    return {value.strip().casefold() for value in track.tags if value.strip()}


def has_features(track: Track) -> bool:
    return (
        bool(tags(track))
        or track.tempo is not None
        or track.loudness is not None
        or track.ab_loudness is not None
        or track.onset_rate is not None
    )


def distance(first: Track, second: Track) -> float:
    one, two = tags(first), tags(second)
    distances: list[tuple[float, float]] = []
    if one and two:
        distances.append((0.62, 1 - len(one & two) / len(one | two)))
    if first.tempo is not None and second.tempo is not None:
        distances.append((0.28, min(abs(first.tempo - second.tempo) / 90, 1)))
    if first.loudness is not None and second.loudness is not None:
        distances.append((0.10, min(abs(first.loudness - second.loudness) / 20, 1)))
    elif first.ab_loudness is not None and second.ab_loudness is not None:
        distances.append((0.07, min(abs(first.ab_loudness - second.ab_loudness) / 0.6, 1)))
    if first.onset_rate is not None and second.onset_rate is not None:
        weight = min(0.03, 1 - sum(part for part, _ in distances))
        distances.append((max(weight, 0), min(abs(first.onset_rate - second.onset_rate) / 6, 1)))
    # Keep unsupported comparisons eligible with an explicit uncertainty cost.
    coverage = sum(weight for weight, _ in distances)
    return sum(weight * value for weight, value in distances) + (1 - coverage) * 0.7


DIRECTION_TAGS = {
    "calma": {"calming", "relaxed", "somber", "ambient", "mood_relaxed"},
    "energia": {"action", "driving", "intense", "uplifting", "aggressive", "mood_party"},
}
HORIZON = 8


def fill(session: Session, reset: bool = False) -> None:
    by_id = {track.id: track for track in session.tracks}
    passed = {event.id for event in session.history}
    excluded = passed | set(session.manual_queue) | {session.current_id}
    if reset:
        session.upcoming.clear()
    excluded.update(session.upcoming)
    remaining = [track for track in session.tracks if track.id not in excluded]
    anchor = by_id.get(session.anchor_id)
    previous = by_id.get(
        session.upcoming[-1]
        if session.upcoming
        else session.manual_queue[-1]
        if session.manual_queue
        else session.current_id
    )
    rejected = by_id.get(session.rejected_id)
    while remaining and len(session.upcoming) < HORIZON:

        def score(
            candidate: Occurrence, previous: Occurrence | None = previous
        ) -> tuple[float, int]:
            cost = distance(previous, candidate) if previous else 0.0
            if anchor and previous and anchor.id != previous.id:
                cost = 0.75 * cost + 0.25 * distance(anchor, candidate)
            if (
                previous
                and not previous.spotify_uri
                and not candidate.spotify_uri
                and previous.artist.casefold() == candidate.artist.casefold()
            ):
                cost += 0.04
            if rejected and session.consecutive_skips >= 2:
                cost += 0.2 * (1 - distance(rejected, candidate))
            if (
                session.direction != "seguir"
                and tags(candidate) & DIRECTION_TAGS[session.direction]
            ):
                cost -= 0.25
            return cost, candidate.id

        previous = min(remaining, key=score)
        remaining.remove(previous)
        session.upcoming.append(previous.id)


def make_session(id: str, title: str, tracks: Iterable[Track]) -> Session:
    entries = [Occurrence(id=i, **track.model_dump()) for i, track in enumerate(tracks, 1)]
    return Session(id=id, title=title, tracks=entries)


def queued_track(session: Session, id: int | None) -> Occurrence:
    passed = {event.id for event in session.history}
    if id is None or id in passed or id == session.current_id:
        raise ValueError("La pista ya está sonando o pasó en esta sesión.")
    item = next((track for track in session.tracks if track.id == id), None)
    if item is None:
        raise ValueError("Esta pista no está en la playlist.")
    return item


def advance(session: Session) -> None:
    session.current_id = (
        session.manual_queue.pop(0)
        if session.manual_queue
        else session.upcoming.pop(0)
        if session.upcoming
        else None
    )


def apply(session: Session, command: Action) -> None:
    kind = command.kind
    if kind == "restart":
        session.history.clear()
        session.manual_queue.clear()
        session.upcoming.clear()
        session.current_id = session.anchor_id = session.rejected_id = None
        session.consecutive_skips = 0
        session.direction = "seguir"
    elif kind == "play":
        if command.id is not None:
            chosen = queued_track(session, command.id)
            if session.current_id is not None:
                session.history.append(PlayEvent(id=session.current_id, action="redirected"))
            if chosen.id in session.manual_queue:
                session.manual_queue.remove(chosen.id)
            session.current_id = session.anchor_id = chosen.id
            session.direction = "seguir"
            session.rejected_id = None
            session.consecutive_skips = 0
            fill(session, reset=True)
        elif session.current_id is None:
            if session.history and not (session.manual_queue or session.upcoming):
                raise ValueError(
                    "Terminaste la playlist. Inicia otra pasada para volver a escucharla."
                )
            fill(session)
            advance(session)
            session.anchor_id = session.current_id
            fill(session, reset=True)
    elif kind in {"finish", "skip"}:
        if session.current_id is None or command.id != session.current_id:
            raise ValueError("La pista actual ya cambió.")
        current = session.current_id
        session.history.append(
            PlayEvent(id=current, action="finished" if kind == "finish" else "skipped")
        )
        if kind == "skip":
            session.consecutive_skips += 1
            if session.consecutive_skips >= 2:
                session.rejected_id = current
                fill(session, reset=True)
        else:
            previously_avoiding = session.rejected_id is not None
            session.consecutive_skips = 0
            session.rejected_id = None
            if previously_avoiding:
                fill(session, reset=True)
        advance(session)
        fill(session)
    elif kind in {"queue", "add"}:
        if kind == "add":
            if command.track is None or len(session.tracks) >= 10_000:
                raise ValueError("Se requiere una pista y espacio disponible en la playlist.")
            item = Occurrence(id=len(session.tracks) + 1, **command.track.model_dump())
            session.tracks.append(item)
        else:
            item = queued_track(session, command.id)
        if item.id not in session.manual_queue:
            session.manual_queue.append(item.id)
        fill(session, reset=True)
    elif kind == "direction":
        if command.direction is None:
            raise ValueError("Selecciona una dirección.")
        session.direction = command.direction
        session.rejected_id = None
        session.consecutive_skips = 0
        fill(session, reset=True)

    session.revision += 1
