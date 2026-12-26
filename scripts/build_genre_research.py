"""Cross MediaEval genre annotations with local AcousticBrainz features."""

import bz2
import csv
import hashlib
import json
import unicodedata
from pathlib import Path
from uuid import UUID

import duckdb

from scripts.build_catalog import ROOT

CHECKSUMS = {
    ("discogs", "train"): "062fc31d1d74ee9f36718eb2a934be79",
    ("discogs", "validation"): "1b9ae2055c3b4b32c5219ee93992de9e",
    ("lastfm", "train"): "797a4d6dfcdbe9c405f336225a97fd9e",
    ("lastfm", "validation"): "9fc1ced2b4317993ad91fd59e718f7ef",
    ("tagtraum", "train"): "91c1f0a325e8972dc63a02f8632b52be",
    ("tagtraum", "validation"): "3ff8d4dec1d43bdc791b8a502eedba5b",
}


def clean_row(row):
    if len(row) < 3:
        return None
    try:
        mbid = UUID(row[0].strip())
    except ValueError:
        return None
    labels = {
        " ".join(unicodedata.normalize("NFKC", label).casefold().split())
        for label in row[2:]
        if label.strip()
    }
    return (mbid, sorted(labels)) if labels else None


def stage(raw: Path, temp: Path) -> dict:
    counts = {"read": 0, "rejected": 0}
    with temp.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["mbid", "source", "split", "labels"])
        for (source, split), expected in CHECKSUMS.items():
            path = raw / f"acousticbrainz-mediaeval-{source}-{split}.tsv.bz2"
            with path.open("rb") as compressed:
                actual = hashlib.file_digest(compressed, lambda: hashlib.md5(usedforsecurity=False))
            if actual.hexdigest() != expected:
                raise ValueError(f"Invalid published checksum for {path}")
            with bz2.open(path, "rt", newline="", encoding="utf-8-sig") as archive:
                for row in csv.reader(archive, delimiter="\t", quoting=csv.QUOTE_NONE):
                    if not row or row[0].strip() == "recordingmbid":
                        continue
                    counts["read"] += 1
                    item = clean_row(row)
                    if item:
                        writer.writerow([item[0], source, split, json.dumps(item[1])])
                    else:
                        counts["rejected"] += 1
    return counts


def build(root: Path = ROOT) -> None:
    folder = root / "built"
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / "genre-research.parquet"
    staging = folder / "genre-research.next.parquet"
    annotations = folder / "genre-annotations.next.parquet"
    temp = folder / "genre-research.csv"
    features = folder / "features.parquet"
    existing = folder / "genre-annotations.parquet"
    report_path = folder / "genre-research.json"
    previous = json.loads(report_path.read_text()) if report_path.is_file() else {}
    source_hashes = {f"{name}-{split}": checksum for (name, split), checksum in CHECKSUMS.items()}
    reuse = existing.is_file() and previous.get("source_md5") == source_hashes
    counts = previous["rows"] if reuse else stage(root / "raw/genre", temp)
    with duckdb.connect(config={"threads": "2", "memory_limit": "1500MB"}) as con:
        con.execute("SET preserve_insertion_order=false")
        if reuse:
            annotations = existing
        else:
            con.execute(f"""
            COPY (
                SELECT g.mbid::UUID AS mbid, g.source, g.split,
                       list_sort(list_distinct(flatten(list(g.labels::JSON::VARCHAR[])))) AS labels
                FROM read_csv('{temp}', header=true, all_varchar=true) g
                GROUP BY g.mbid, g.source, g.split ORDER BY mbid, g.source, g.split
            ) TO '{annotations}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """)
        con.execute(f"""
            CREATE VIEW genre AS SELECT * FROM read_parquet('{annotations}');
            CREATE VIEW acoustic AS SELECT * FROM read_parquet('{features}');
            CREATE VIEW matched AS SELECT g.* FROM genre g
                SEMI JOIN acoustic USING (mbid)
        """)
        available = set(con.table("acoustic").columns)
        signals = ["tempo", "ab_loudness", "onset_rate", "dynamic_complexity", "relaxed", "party"]
        columns = [f"a.{name}" if name in available else f"NULL AS {name}" for name in signals]
        con.execute(f"""
            COPY (
                SELECT g.*, {",".join(columns)} FROM genre g JOIN acoustic a USING (mbid)
                ORDER BY mbid, source, split
            ) TO '{staging}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """)
        by_source = [
            {"source": source, "recordings": recordings, "matched": matched}
            for source, recordings, matched in con.execute("""
                SELECT g.source, count(DISTINCT g.mbid), count(DISTINCT m.mbid)
                FROM genre g LEFT JOIN matched m USING (mbid, source, split)
                GROUP BY g.source ORDER BY g.source
            """).fetchall()
        ]
        total, covered, multiple = con.execute("""
            SELECT (SELECT count(DISTINCT mbid) FROM genre), count(*),
                   count(*) FILTER (WHERE sources > 1)
            FROM (SELECT mbid, count(DISTINCT source) AS sources FROM matched GROUP BY mbid)
        """).fetchone()
    report = {
        "dataset": "https://doi.org/10.5281/zenodo.2553414",
        "license": "CC BY-NC-SA 4.0",
        "rows": counts,
        "source_md5": source_hashes,
        "recordings_with_genre_annotations": total,
        "recordings_matched_to_acousticbrainz": covered,
        "matched_with_multiple_genre_sources": multiple,
        "by_source": by_source,
    }
    staging.replace(output)
    report_tmp = folder / "genre-research.next.json"
    report_tmp.write_text(json.dumps(report, indent=2) + "\n")
    report_tmp.replace(folder / "genre-research.json")
    if not reuse:
        temp.unlink()
        annotations.replace(existing)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    build()
