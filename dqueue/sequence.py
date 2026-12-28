from collections import Counter
from collections.abc import Iterable
from dataclasses import dataclass, field
from heapq import nsmallest
from typing import Literal

from pydantic import BaseModel, Field, field_validator

Direction = Literal["seguir", "calma", "energia"]
Period = Literal["madrugada", "mañana", "tarde", "noche"]
Energy = Literal["calma", "energia"]


class Track(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    artist: str = Field(min_length=1, max_length=300)
    recording_id: str | None = Field(default=None, max_length=100)
    tags: list[str] = Field(default_factory=list, max_length=32)
    styles: list[str] = Field(default_factory=list, max_length=64)
    tempo: float | None = Field(default=None, gt=0, le=500)
    ab_loudness: float | None = Field(default=None, ge=0, le=1)
    onset_rate: float | None = Field(default=None, ge=0)
    loudness: float | None = Field(default=None, ge=-100, le=0)
    source_url: str | None = None
    audio_url: str | None = Field(
        default=None, pattern=r"^/(media/[a-zA-Z0-9_-]+\.mp3|api/local/media/[a-f0-9]{64})$"
    )
    seconds: int | None = Field(default=None, gt=0)
    license: str | None = None
    spotify_uri: str | None = Field(default=None, pattern=r"^spotify:track:[A-Za-z0-9]{22}$")


class Playlist(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    tracks: list[Track] = Field(min_length=1, max_length=10_000)


class Occurrence(Track):
    id: int


class PlayEvent(BaseModel):
    id: int
    action: Literal["finished", "skipped", "redirected"]


class SessionState(BaseModel):
    id: str
    title: str
    current_id: int | None = None
    history: list[PlayEvent] = Field(default_factory=list)
    manual_queue: list[int] = Field(default_factory=list)
    upcoming: list[int] = Field(default_factory=list)
    direction: Direction = "seguir"
    anchor_id: int | None = None
    consecutive_skips: int = 0
    rejected_id: int | None = None
    pass_number: int = 1
    revision: int = 0
    direction_supported: bool | None = None


class Session(SessionState):
    tracks: list[Occurrence]


class Action(BaseModel):
    kind: Literal[
        "play", "skip", "finish", "queue", "add", "direction", "restart", "label", "ambience"
    ]
    revision: int = Field(ge=0)
    id: int | None = None
    track: Track | None = None
    direction: Direction | None = None
    period: Period | None = None
    position_seconds: float | None = Field(default=None, ge=0, allow_inf_nan=False)
    energy: Literal["calma", "energia", "auto"] | None = None
    ambiences: list[str] | None = Field(default=None, max_length=12)

    @field_validator("ambiences")
    @classmethod
    def clean_ambiences(cls, values):
        if values is None:
            return None
        names = list(dict.fromkeys(" ".join(v.casefold().split()) for v in values))
        if any(not v or len(v) > 50 for v in names):
            raise ValueError("Usa nombres de ambiente de 1 a 50 caracteres.")
        return names


def tags(track: Track) -> set[str]:
    return {value.strip().casefold() for value in track.tags if value.strip()}


def has_features(track: Track) -> bool:
    return (
        bool(tags(track))
        or bool(style_keys(track))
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
    coverage = sum(weight for weight, _ in distances)
    base = sum(weight * value for weight, value in distances) + (1 - coverage) * 0.7
    if first.styles and second.styles:
        left, right = style_keys(first), style_keys(second)
        if left and right:
            return 0.65 * base + 0.35 * (1 - len(left & right) / len(left | right))
    return base


def style_keys(track: Track) -> set[str]:
    return {s.strip().casefold() for s in track.styles if s.strip()}


def feature_mask(track: Track) -> int:
    """Each bit represents one comparable source signal, including valid zero values."""
    values = (
        bool(tags(track)),
        bool(style_keys(track)),
        track.tempo is not None,
        track.loudness is not None,
        track.ab_loudness is not None,
        track.onset_rate is not None,
    )
    return sum(1 << i for i, present in enumerate(values) if present)


def comparable_counts(tracks: list[Track]) -> tuple[int, int]:
    counts = Counter(map(feature_mask, tracks))
    covered = pairs = 0
    for mask, n in counts.items():
        if mask:
            others = sum(m for other, m in counts.items() if mask & other) - 1
            if others:
                covered += n
                pairs += n * others
    return covered, pairs // 2


DIRECTION_TAGS = {
    "calma": {"calming", "relaxed", "somber", "ambient", "mood_relaxed"},
    "energia": {
        "action",
        "driving",
        "intense",
        "uplifting",
        "aggressive",
        "mood_party",
        "mood_aggressive",
    },
}
HORIZON = 8


def estimate_energy(track: Track) -> float | None:
    """Signed estimate, not a permanent tag. No direction from tempo alone."""
    names = tags(track)
    calm = bool(names & DIRECTION_TAGS["calma"])
    energetic = bool(names & DIRECTION_TAGS["energia"])
    if calm != energetic:
        return 1.0 if energetic else -1.0
    if track.ab_loudness is not None and track.onset_rate is not None:
        return 0.7 * (track.ab_loudness - 0.5) + 0.3 * (min(track.onset_rate / 6, 1) - 0.5)
    return None


@dataclass
class SimilarityGraph:
    """Implicit undirected acoustic graph with separate directed placement evidence."""

    labels: dict[int, Energy] = field(default_factory=dict)
    ambiences: dict[int, list[str]] = field(default_factory=dict)
    placement: dict[tuple[str, str, Direction], float] = field(default_factory=dict)
    ambience_votes: dict[tuple[str, str, Direction], float] = field(default_factory=dict)
    period_bias: float = 0.0
    recent: Counter[str] = field(default_factory=Counter)

    def energy(self, node: Occurrence) -> float | None:
        if node.id in self.labels:
            return 1.0 if self.labels[node.id] == "energia" else -1.0
        return estimate_energy(node)

    def edge(self, a: Occurrence, b: Occurrence) -> float:
        base = distance(a, b)
        if a.id in self.labels or b.id in self.labels:
            left, right = self.energy(a), self.energy(b)
            if left is not None and right is not None:
                base = 0.75 * base + 0.25 * abs(left - right) / 2
        if a.id in self.ambiences and b.id in self.ambiences:
            common = set(self.ambiences[a.id]) & set(self.ambiences[b.id])
            base = 0.6 * base + 0.4 * (0 if common else 1)
        return base

    def neighbors(self, node: Occurrence, tracks: list[Occurrence], k: int):
        def comparable(other: Occurrence) -> bool:
            return (
                bool(node_mask & feature_mask(other))
                or (node.id in self.ambiences and other.id in self.ambiences)
                or (
                    (node.id in self.labels or other.id in self.labels)
                    and self.energy(node) is not None
                    and self.energy(other) is not None
                )
            )

        node_mask = feature_mask(node)
        return nsmallest(
            k, ((self.edge(node, t), t.id) for t in tracks if t.id != node.id and comparable(t))
        )

    def adjustment(self, prev: Occurrence | None, candidate: Occurrence, mode: Direction) -> float:
        bonus = 0.0
        if prev and prev.recording_id and candidate.recording_id:
            key = (prev.recording_id, candidate.recording_id, mode)
            if key in self.placement:
                bonus = self.placement[key]
            elif self.ambience_votes and prev.recording_id != candidate.recording_id:
                left = self.ambiences.get(prev.id, [])
                right = self.ambiences.get(candidate.id, [])
                if len(left) == len(right) == 1:
                    bonus = self.ambience_votes.get((left[0], right[0], mode), 0.0)
        if candidate.recording_id:
            repeats = max(0, self.recent[candidate.recording_id] - 1)
            bonus -= 0.015 * min(3, repeats)
        if mode != "seguir" or self.period_bias:
            strength = self.energy(candidate) or 0.0
            if mode == "seguir":
                bonus += self.period_bias * strength
            else:
                sign = 1 if mode == "energia" else -1
                bonus += 0.25 * max(0, sign * strength)
        return bonus


def fill(session: Session, graph: SimilarityGraph, reset: bool = False) -> None:
    by_id = {track.id: track for track in session.tracks}
    passed = {event.id for event in session.history}
    excluded = passed | set(session.manual_queue) | {session.current_id}
    if reset:
        session.upcoming.clear()
    excluded.update(session.upcoming)
    remaining = [track for track in session.tracks if track.id not in excluded]
    session.direction_supported = None
    if session.direction != "seguir":
        sign = 1 if session.direction == "energia" else -1
        session.direction_supported = any(
            sign * (graph.energy(t) or 0) > 0
            for t in remaining + [by_id[i] for i in session.upcoming]
        )
    anchor = by_id.get(session.anchor_id)
    previous = by_id.get(
        session.upcoming[-1]
        if session.upcoming
        else session.manual_queue[-1]
        if session.manual_queue
        else session.current_id
    )
    rejected = by_id.get(session.rejected_id)
    # Tie rotation uses the starting position even when that song is no longer
    # a musical reference. A lone skip conveys no direction without features.
    opener = anchor
    if rejected:
        if anchor and any(e.id == anchor.id and e.action == "skipped" for e in session.history):
            anchor = None
        if previous is rejected:
            previous = next(
                (by_id[e.id] for e in reversed(session.history) if e.action == "finished"),
                anchor or rejected,
            )
    anchor_cost = {t.id: graph.edge(anchor, t) for t in remaining} if anchor else {}
    compare_artists = not any(t.spotify_uri for t in session.tracks)
    offset = 0
    if (
        compare_artists
        and not graph.labels
        and not graph.ambiences
        and not any(has_features(t) for t in session.tracks)
    ):
        offset = session.pass_number - 1
        if opener and (not opener.recording_id or session.pass_number > 1):
            offset += opener.id
        if rejected and session.consecutive_skips >= 2:
            offset = rejected.id + len(remaining) // 2
    while remaining and len(session.upcoming) < HORIZON:

        def score(
            candidate: Occurrence, previous: Occurrence | None = previous
        ) -> tuple[float, int]:
            if anchor and previous is anchor:
                cost = anchor_cost[candidate.id]
            else:
                cost = graph.edge(previous, candidate) if previous else 0.0
                if anchor and previous:
                    cost = 0.75 * cost + 0.25 * anchor_cost[candidate.id]
            if (
                previous
                and compare_artists
                and previous.artist.casefold() == candidate.artist.casefold()
            ):
                cost += 0.04
            if rejected:
                strength = min(1.2, 0.1 + 0.55 * (session.consecutive_skips - 1))
                cost += strength * (1 - graph.edge(rejected, candidate))
            cost -= graph.adjustment(previous, candidate, session.direction)
            return cost, (candidate.id - 1 - offset) % len(session.tracks)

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


def apply(session: Session, command: Action, graph: SimilarityGraph | None = None) -> None:
    graph = graph or SimilarityGraph()
    kind = command.kind
    if kind == "restart":
        session.direction_supported = None
        session.pass_number += 1
        session.history.clear()
        session.manual_queue.clear()
        session.upcoming.clear()
        session.current_id = session.anchor_id = session.rejected_id = None
        session.consecutive_skips = 0
        session.direction = "seguir"
    elif kind == "ambience":
        if command.id is None or command.id != session.current_id or command.ambiences is None:
            raise ValueError("Indica los ambientes de la pista actual.")
        fill(session, graph, reset=True)
    elif kind == "label":
        if command.id is None or command.id != session.current_id or not command.energy:
            raise ValueError("Elige la intensidad de la pista actual.")
        fill(session, graph, reset=True)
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
            fill(session, graph, reset=True)
        elif session.current_id is None:
            if session.history and not (session.manual_queue or session.upcoming):
                raise ValueError(
                    "Terminaste la playlist. Inicia otra pasada para volver a escucharla."
                )
            fill(session, graph)
            advance(session)
            session.anchor_id = session.current_id
            fill(session, graph, reset=True)
    elif kind in {"finish", "skip"}:
        if session.current_id is None or command.id != session.current_id:
            raise ValueError("La pista actual ya cambió.")
        current = session.current_id
        session.history.append(
            PlayEvent(id=current, action="finished" if kind == "finish" else "skipped")
        )
        if kind == "skip":
            session.consecutive_skips += 1
            session.rejected_id = current
            fill(session, graph, reset=True)
        else:
            previously_avoiding = session.rejected_id is not None
            session.consecutive_skips = 0
            session.rejected_id = None
            if previously_avoiding:
                fill(session, graph, reset=True)
        advance(session)
        fill(session, graph)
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
        fill(session, graph, reset=True)
    elif kind == "direction":
        if command.direction is None:
            raise ValueError("Selecciona una dirección.")
        session.direction = command.direction
        session.rejected_id = None
        session.consecutive_skips = 0
        fill(session, graph, reset=True)

    session.revision += 1
