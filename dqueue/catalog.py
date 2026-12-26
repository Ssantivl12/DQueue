"""Read the local Parquet catalog. Spotify IDs are used only to address playback."""

import json
import os
import re
from collections.abc import Iterable
from pathlib import Path
from uuid import UUID

import duckdb

from .sequence import Track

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
    for key, filename in (("references", "references/report.json"), ("pipeline", "pipeline.json")):
        path = directory / filename
        if path.is_file():
            description[key] = json.loads(path.read_text(encoding="utf-8"))
    raw = directory.parent / "raw"
    if raw.is_dir():
        sizes = {}
        for file in raw.glob("*"):
            if file.name.removesuffix(".part").endswith((".tar.bz2", ".tar.zst")):
                try:
                    sizes[file.name] = file.stat().st_size
                except FileNotFoundError:
                    pass
        description["archive_bytes"] = sizes
        expected = raw / "sizes.json"
        if expected.is_file():
            targets = json.loads(expected.read_text(encoding="utf-8"))
            received = {
                name: max(sizes.get(name, 0), sizes.get(name + ".part", 0)) for name in targets
            }
            description["downloads"] = {
                "bytes": sum(received.values()),
                "total": sum(targets.values()),
                "complete": sum(name in sizes and sizes[name] == n for name, n in targets.items()),
                "files": len(targets),
            }
        description["processed_mood_shards"] = len(list((directory / "high").glob("*.parquet")))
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
            selections.append(
                "SELECT unnest(?::VARCHAR[]) AS lookup, try_cast(lookup AS UUID) AS mbid"
            )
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
                selections.append(
                    "SELECT unnest(?::VARCHAR[]) AS lookup, unnest(?::UUID[]) AS mbid"
                )
                params.extend([list(verified), list(verified.values())])
        if not selections:
            return {}
        query = " UNION ALL ".join(selections)
        values = ["tempo", "ab_loudness", "onset_rate", *MOODS]
        projected = [
            f"try_cast(f.{name} AS DOUBLE) AS {name}" if name in columns else f"NULL AS {name}"
            for name in values
        ]
        matches = ""
        target = "l.mbid"
        redirects = directory / "feature-redirects.parquet"
        if redirects.is_file():
            connection.read_parquet(str(redirects)).create_view("redirects")
            matches = "LEFT JOIN redirects r ON r.mbid = l.mbid"
            target = "coalesce(r.old_mbid, l.mbid)"
        connection.execute(
            f"CREATE TEMP TABLE wanted AS SELECT l.lookup, {target} AS mbid FROM ({query}) l {matches}",
            params,
        )
        styles = {}
        annotations = directory / "genre-annotations.parquet"
        if annotations.is_file():
            connection.read_parquet(str(annotations)).create_view("annotations")
            for lookup, mbid, labels in connection.execute("""
                SELECT w.lookup, w.mbid, list_sort(list_distinct(flatten(list(a.labels))))
                FROM wanted w JOIN annotations a USING(mbid) GROUP BY w.lookup, w.mbid
            """).fetchall():
                styles[lookup] = (str(mbid), labels[:64])
        rows = connection.execute(
            f"SELECT l.lookup, f.mbid, {','.join(projected)} FROM wanted l JOIN features f USING(mbid)"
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
    for lookup, (mbid, labels) in styles.items():
        entry = results.setdefault(lookup, {"recording_id": mbid})
        entry["styles"] = labels
        entry.setdefault("source_url", "https://doi.org/10.5281/zenodo.2553414")
    return results


def enrich_tracks(tracks: list[Track]) -> list[Track]:
    pending = {}
    mbids, isrcs = set(), set()
    for index, track in enumerate(tracks):
        if not track.recording_id:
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
            values = {
                key: value
                for key, value in features[reference].items()
                if key != "recording_id"
                and (getattr(tracks[index], key) is None or getattr(tracks[index], key) == [])
            }
            values["recording_id"] = features[reference]["recording_id"]
            enriched[index] = tracks[index].model_copy(update=values)
    return enriched
