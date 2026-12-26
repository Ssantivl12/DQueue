"""Download and sanitize public music annotations for local research."""

import argparse
import csv
import hashlib
import json
import math
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from io import TextIOWrapper
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import duckdb
import httpx

ROOT = Path(__file__).resolve().parents[1] / "data" / "catalog"
JAMENDO = "https://github.com/MTG/mtg-jamendo-dataset"
JAMENDO_COMMIT = "cafd8e20c265ed84f1e61f1c875327971f43a62f"
JAMENDO_RAW = f"https://raw.githubusercontent.com/MTG/mtg-jamendo-dataset/{JAMENDO_COMMIT}/data"
DEAM = "https://zenodo.org/records/11400122"
DEAM_ORIGIN = "https://cvml.unige.ch/databases/DEAM"
DEAM_AVERAGES = "annotations/annotations averaged per song"
JAMENDO_CATEGORIES = {"genre": "genres", "instrument": "instruments", "mood/theme": "mood_themes"}


@dataclass(frozen=True)
class Artifact:
    name: str
    url: str
    sha256: str


JAMENDO_METADATA = Artifact(
    "raw.meta.tsv",
    f"{JAMENDO_RAW}/raw.meta.tsv",
    "bb1efa2876536cbe1a8b67db5dda15249ca144f0cff69e481b638803cbdc9aca",
)
JAMENDO_ANNOTATIONS = Artifact(
    "raw_30s_cleantags_50artists.tsv",
    f"{JAMENDO_RAW}/raw_30s_cleantags_50artists.tsv",
    "a30655f45f4a7b4f9dba2d6b51d78733be33687eae3e8b9795e2234d54ef4e56",
)
DEAM_METADATA = Artifact(
    "deam-metadata.zip",
    f"{DEAM_ORIGIN}/metadata.zip",
    "3d1d5ab42e852803a770f2cfbd685c6b464e1ebe76f26b0e10954597902b90f8",
)
DEAM_ANNOTATIONS = Artifact(
    "DEAM_Annotations.zip",
    f"{DEAM}/files/DEAM_Annotations.zip?download=1",
    "8aef028d6b3d8592b755ae6aefc61c0f9962dce8af9c6bd231d4dc59d59670fd",
)
ARTIFACTS = (JAMENDO_METADATA, JAMENDO_ANNOTATIONS, DEAM_METADATA, DEAM_ANNOTATIONS)


def verified(path: Path, expected_hash: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest() == expected_hash


def obtain(client: httpx.Client, raw: Path, artifact: Artifact, offline: bool) -> Path:
    path = raw / artifact.name
    if verified(path, artifact.sha256):
        return path
    if offline:
        raise ValueError(f"Missing or invalid cached digest for {path}")
    with TemporaryDirectory(dir=raw) as temporary:
        staging = Path(temporary) / artifact.name
        with client.stream("GET", artifact.url, follow_redirects=True) as response:
            response.raise_for_status()
            with staging.open("wb") as stream:
                stream.writelines(response.iter_bytes())
        if not verified(staging, artifact.sha256):
            raise ValueError(f"Unexpected SHA256 for {artifact.url}")
        staging.replace(path)
    return path


def text_value(value: str) -> str | None:
    result = " ".join(unicodedata.normalize("NFC", value).split())
    return None if result.casefold() in {"", "n/a", "null"} else result


def number(value: str, lower: float, upper: float) -> float | None:
    try:
        result = float(value)
    except ValueError:
        return None
    return result if math.isfinite(result) and lower <= result <= upper else None


def add_by_id(rows: dict, conflicts: set, key, value: dict, counts: Counter) -> None:
    if key in conflicts:
        counts["conflicting_rows"] += 1
    elif key not in rows:
        rows[key] = value
    elif rows[key] == value:
        counts["duplicate_rows"] += 1
    else:
        del rows[key]
        conflicts.add(key)
        counts["conflicting_rows"] += 2


def jamendo(raw: Path) -> tuple[list[dict], dict]:
    metadata, tracks = {}, {}
    metadata_stats, label_stats = Counter(), Counter()
    metadata_conflicts, label_conflicts = set(), set()
    options = {"delimiter": "\t", "quoting": csv.QUOTE_NONE}
    with (raw / JAMENDO_METADATA.name).open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, **options)
        expected = [
            "TRACK_ID",
            "ARTIST_ID",
            "ALBUM_ID",
            "TRACK_NAME",
            "ARTIST_NAME",
            "ALBUM_NAME",
            "RELEASEDATE",
            "URL",
        ]
        if next(reader) != expected:
            raise ValueError("Unexpected Jamendo metadata header.")
        for row in reader:
            metadata_stats["rows"] += 1
            if len(row) != 8 or not re.fullmatch(r"track_\d+", row[0]):
                metadata_stats["invalid_rows"] += 1
                continue
            track, artist_id, album_id, title, artist, album, date, _ = row
            add_by_id(
                metadata,
                metadata_conflicts,
                track,
                {
                    "artist_id": artist_id,
                    "album_id": album_id,
                    "title": text_value(title),
                    "artist": text_value(artist),
                    "album": text_value(album),
                    "release_date": text_value(date),
                },
                metadata_stats,
            )
    with (raw / JAMENDO_ANNOTATIONS.name).open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, **options)
        if next(reader) != ["TRACK_ID", "ARTIST_ID", "ALBUM_ID", "PATH", "DURATION", "TAGS"]:
            raise ValueError("Unexpected Jamendo annotation header.")
        for row in reader:
            label_stats["rows"] += 1
            if len(row) < 6 or not re.fullmatch(r"track_\d+", row[0]):
                label_stats["invalid_rows"] += 1
                continue
            track, artist_id, album_id, _, duration, *tags = row
            categories = {category: set() for category in JAMENDO_CATEGORIES.values()}
            for tag in tags:
                kind, _, label = tag.partition("---")
                label = text_value(label)
                if kind in JAMENDO_CATEGORIES and label:
                    categories[JAMENDO_CATEGORIES[kind]].add(label.casefold())
                else:
                    label_stats["invalid_tags"] += 1
            if not any(categories.values()):
                label_stats["invalid_rows"] += 1
                continue
            meta = metadata.get(track)
            matching_meta = meta and (meta["artist_id"], meta["album_id"]) == (artist_id, album_id)
            if meta is not None and not matching_meta:
                label_stats["metadata_id_disagreements"] += 1
            add_by_id(
                tracks,
                label_conflicts,
                track,
                {
                    "track_id": track,
                    "artist_id": artist_id,
                    "album_id": album_id,
                    **{
                        k: meta[k] if matching_meta else None
                        for k in (
                            "title",
                            "artist",
                            "album",
                            "release_date",
                        )
                    },
                    "duration_seconds": number(duration, 0.001, float("inf")),
                    **{category: sorted(values) for category, values in categories.items()},
                },
                label_stats,
            )
    return list(tracks.values()), {
        "metadata": dict(metadata_stats),
        "annotations": dict(label_stats),
        "recordings": len(tracks),
        "recordings_with_metadata": sum(value["title"] is not None for value in tracks.values()),
        **{
            f"recordings_with_{category}": sum(bool(track[category]) for track in tracks.values())
            for category in JAMENDO_CATEGORIES.values()
        },
    }


def deam_metadata(raw: Path) -> tuple[dict, Counter]:
    tracks, conflicts, counts = {}, set(), Counter()
    fields = {
        2013: (2, 3, None, 6),
        2014: (1, 3, 2, 4),
        2015: (3, 2, 4, 5),
    }
    with ZipFile(raw / DEAM_METADATA.name) as archive:
        for year, positions in fields.items():
            with TextIOWrapper(
                archive.open(f"metadata/metadata_{year}.csv"), encoding="utf-8-sig", newline=""
            ) as stream:
                reader = csv.reader(stream)
                next(reader)
                for row in reader:
                    counts["rows"] += 1
                    expected = len(row) >= 8 if year == 2014 else len(row) == 7
                    if (
                        not expected
                        or not row[0].strip().isdecimal()
                        or (year == 2015 and row[6].strip())
                    ):
                        counts["invalid_rows"] += 1
                        continue
                    song_id = int(row[0])
                    values = [
                        text_value(row[index]) if index is not None else None for index in positions
                    ]
                    add_by_id(
                        tracks,
                        conflicts,
                        song_id,
                        {
                            "edition": year,
                            **dict(zip(("artist", "title", "album", "genre"), values, strict=True)),
                        },
                        counts,
                    )
    return tracks, counts


def deam_static(archive: ZipFile, metadata: dict) -> tuple[list[dict], dict]:
    tracks, conflicts, counts = {}, set(), Counter()
    fields = {
        "valence_mean": (1, 9),
        "valence_std": (0, 9),
        "arousal_mean": (1, 9),
        "arousal_std": (0, 9),
    }
    for name in ("1_2000", "2000_2058"):
        path = f"{DEAM_AVERAGES}/song_level/static_annotations_averaged_songs_{name}.csv"
        with TextIOWrapper(archive.open(path), encoding="utf-8-sig", newline="") as stream:
            reader = csv.DictReader(stream, skipinitialspace=True)
            if not {"song_id", *fields} <= set(reader.fieldnames or ()):
                raise ValueError(f"Unexpected DEAM static annotation header in {name}")
            for row in reader:
                counts["rows"] += 1
                if not (row["song_id"] or "").strip().isdecimal():
                    counts["invalid_rows"] += 1
                    continue
                song_id = int(row["song_id"])
                scores = {key: number(row[key] or "", *bounds) for key, bounds in fields.items()}
                if scores["valence_mean"] is None or scores["arousal_mean"] is None:
                    counts["invalid_rows"] += 1
                    continue
                add_by_id(
                    tracks,
                    conflicts,
                    song_id,
                    {
                        "song_id": song_id,
                        **{
                            key: metadata.get(song_id, {}).get(key)
                            for key in (
                                "title",
                                "artist",
                                "album",
                                "genre",
                                "edition",
                            )
                        },
                        **scores,
                    },
                    counts,
                )
    return list(tracks.values()), {
        "annotations": dict(counts),
        "recordings": len(tracks),
        "recordings_with_metadata": sum(row["title"] is not None for row in tracks.values()),
    }


def deam_dynamic(archive: ZipFile, destination: Path, song_ids: set[int]) -> dict:
    counts = Counter()
    with destination.open("w", encoding="utf-8", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(("song_id", "timestamp_ms", "dimension", "value"))
        for dimension in ("arousal", "valence"):
            path = f"{DEAM_AVERAGES}/dynamic (per second annotations)/{dimension}.csv"
            with TextIOWrapper(archive.open(path), encoding="utf-8-sig", newline="") as source:
                reader = csv.reader(source)
                key, *columns = next(reader)
                timestamps = [re.fullmatch(r"sample_(\d+)ms", key) for key in columns]
                if key != "song_id" or not all(timestamps):
                    raise ValueError(f"Unexpected DEAM {dimension} header")
                times = [int(match[1]) for match in timestamps]
                seen = set()
                for row in reader:
                    if not row or not row[0].isdecimal() or not 2 <= len(row) <= len(times) + 1:
                        counts["invalid_rows"] += 1
                        continue
                    song = int(row[0])
                    if song in seen or song not in song_ids:
                        raise ValueError(f"Unexpected DEAM dynamic {dimension} song ID {song}")
                    seen.add(song)
                    for time, value in zip(times, row[1:], strict=False):
                        if not value.strip():
                            continue
                        observed = number(value, -1, 1)
                        if observed is None:
                            counts["invalid_values"] += 1
                            continue
                        counts[dimension] += 1
                        writer.writerow((song, time, dimension, observed))
                counts[f"{dimension}_recordings"] = len(seen)
    return dict(counts)


def write_catalog(raw: Path, built: Path, staging: Path) -> dict:
    jamendo_rows, jamendo_counts = jamendo(raw)
    deam_meta, deam_meta_counts = deam_metadata(raw)
    dynamic_csv = staging / "dynamic.csv"
    with ZipFile(raw / DEAM_ANNOTATIONS.name) as archive:
        static_rows, static_counts = deam_static(archive, deam_meta)
        dynamic_counts = deam_dynamic(archive, dynamic_csv, {row["song_id"] for row in static_rows})
    tables = {"jamendo": jamendo_rows, "deam_static": static_rows}
    with duckdb.connect(config={"threads": "2"}) as database:
        for name, rows in tables.items():
            if not rows:
                raise ValueError(f"No valid rows in {name}")
            source = staging / f"{name}.json"
            source.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
            primary_key = "track_id" if name == "jamendo" else "song_id"
            database.read_json(str(source), sample_size=-1).order(primary_key).write_parquet(
                str(staging / f"{name}.parquet"), compression="zstd"
            )
        database.read_csv(
            str(dynamic_csv),
            dtype={
                "song_id": "INTEGER",
                "timestamp_ms": "INTEGER",
                "dimension": "VARCHAR",
                "value": "DOUBLE",
            },
        ).order("song_id, dimension, timestamp_ms").write_parquet(
            str(staging / "deam_dynamic.parquet"), compression="zstd"
        )
    report = {
        "purpose": "Non-commercial research",
        "jamendo": {
            "source": JAMENDO,
            "version": JAMENDO_COMMIT,
            "metadata_license": "CC BY-NC-SA 4.0",
            **jamendo_counts,
        },
        "deam": {
            "source": DEAM,
            "manual": f"{DEAM_ORIGIN}/manual.pdf",
            "annotation_archive_license_as_published_on_zenodo": "CC BY 4.0",
            "dataset_license_as_described_in_manual": "CC BY-NC",
            "metadata": dict(deam_meta_counts),
            "static": static_counts,
            "dynamic": dynamic_counts,
        },
        "artifacts": [
            {
                "file": source.name,
                "url": source.url,
                "sha256": source.sha256,
                "bytes": (raw / source.name).stat().st_size,
            }
            for source in ARTIFACTS
        ],
    }
    for name in (*tables, "deam_dynamic"):
        (staging / f"{name}.parquet").replace(built / f"{name}.parquet")
    report_path = staging / "report.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    report_path.replace(built / report_path.name)
    return report


def run(root: Path, offline: bool = False) -> dict:
    raw = root / "raw" / "references"
    built = root / "built" / "references"
    raw.mkdir(parents=True, exist_ok=True)
    built.mkdir(parents=True, exist_ok=True)
    with httpx.Client(timeout=60) as client:
        for artifact in ARTIFACTS:
            obtain(client, raw, artifact, offline)
    with TemporaryDirectory(dir=built) as directory:
        return write_catalog(raw, built, Path(directory))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--offline", action="store_true", help="Require verified cached downloads")
    options = parser.parse_args()
    print(json.dumps(run(options.root.resolve(), offline=options.offline), indent=2))
