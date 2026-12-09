"""Read the local Parquet catalog. Spotify IDs are used only to address playback."""

import json
import os
import re
from collections.abc import Iterable
from pathlib import Path
from uuid import UUID

import duckdb

from .sequence import Track, has_features

DEFAULT = Path(__file__).resolve().parents[1] / "data/catalog/built"
MOODS = ("acoustic", "aggressive", "electronic", "happy", "party", "relaxed", "sad")
ISRC = re.compile(r"[A-Z]{2}[A-Z0-9]{3}[0-9]{7}")


def catalog_root() -> Path:
    return Path(os.environ.get("DQUEUE_CATALOG", DEFAULT))


def stats(root: Path | None = None) -> dict:
    directory = root or catalog_root()
    report = directory / "report.json"
    description = json.loads(report.read_text()) if report.is_file() else {}
    genre = directory / "genre-research.json"
    if genre.is_file():
        description["genre_research"] = json.loads(genre.read_text())
    audit = directory / "isrc-audit.json"
    if audit.is_file():
        description["isrc_sample_check"] = json.loads(audit.read_text())["counts"]
    return description


def read_features(
    *, isrcs: Iterable[str] = (), mbids: Iterable[str] = (), root: Path | None = None
) -> dict[str, dict]:
    directory = root or catalog_root()
    features = directory / "features.parquet"
    core = directory / "isrc.parquet"
    isrc_list = sorted({value for value in isrcs if value})
    mbid_list = sorted({value for value in mbids if value})
    if not features.is_file() or not (isrc_list or mbid_list):
        return {}

    with duckdb.connect(config={"threads": "2", "memory_limit": "800MB"}) as connection:
        rel = connection.read_parquet(str(features))
        columns = set(rel.columns)
        rel.create_view("features")
        selections = []
        params = []
        if mbid_list:
            selections.append("SELECT unnest(?::VARCHAR[]) AS lookup, try_cast(lookup AS UUID) AS mbid")
            params.append(mbid_list)
        if isrc_list and core.is_file():
            connection.read_parquet(str(core)).create_view("isrcs")
            selections.append(
                "SELECT isrc AS lookup,mbid FROM isrcs WHERE isrc IN (SELECT unnest(?))"
            )
            params.append(isrc_list)
        elif isrc_list and (audit := directory / "isrc-audit.json").is_file():
            codes = json.loads(audit.read_text())["codes"]
            verified = {
                code: codes[code]["submitted"][0]
                for code in isrc_list
                if code in codes and codes[code]["status"] == "confirmed"
            }
            if verified:
                selections.append("SELECT unnest(?::VARCHAR[]) AS lookup, unnest(?::UUID[]) AS mbid")
                params.extend([list(verified), list(verified.values())])
        if not selections:
            return {}
        query = " UNION ALL ".join(selections)
        values = ["tempo", "ab_loudness", "onset_rate", *MOODS]
        projected = [
            f"try_cast(f.{name} AS DOUBLE) AS {name}" if name in columns else f"NULL AS {name}"
            for name in values
        ]
        matches = "JOIN features f ON f.mbid = l.mbid"
        redirects = directory / "feature-redirects.parquet"
        if redirects.is_file():
            connection.read_parquet(str(redirects)).create_view("redirects")
            matches = (
                "LEFT JOIN redirects r ON r.mbid = l.mbid "
                "JOIN features f ON f.mbid = coalesce(r.old_mbid, l.mbid)"
            )
        rows = connection.execute(
            f"SELECT l.lookup, f.mbid, {','.join(projected)} FROM ({query}) l {matches}",
            params,
        ).fetchall()
    results = {}
    for lookup, mbid, tempo, loudness, onset, *probabilities in rows:
        tags = [
            f"mood_{mood}"
            for mood, value in zip(MOODS, probabilities, strict=True)
            if value is not None and 0.75 <= value <= 1
        ]
        if tags or any(value is not None for value in (tempo, loudness, onset)):
            results[lookup] = {
                "recording_id": str(mbid),
                "tempo": tempo,
                "ab_loudness": loudness,
                "onset_rate": onset,
                "tags": tags,
                "source_url": f"https://acousticbrainz.org/{mbid}",
            }
    return results


def enrich_tracks(tracks: list[Track]) -> list[Track]:
    pending = {}
    mbids, isrcs = set(), set()
    for index, track in enumerate(tracks):
        if not track.recording_id or has_features(track):
            continue
        reference = track.recording_id.strip()
        try:
            reference = str(UUID(reference))
            mbids.add(reference)
        except ValueError:
            reference = reference.replace("-", "").upper()
            if not ISRC.fullmatch(reference):
                continue
            isrcs.add(reference)
        pending[index] = reference
    features = read_features(mbids=mbids, isrcs=isrcs)
    enriched = list(tracks)
    for index, reference in pending.items():
        if reference in features:
            values = dict(features[reference])
            values["recording_id"] = tracks[index].recording_id
            enriched[index] = tracks[index].model_copy(update=values)
    return enriched
