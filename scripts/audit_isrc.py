"""Check a deterministic sample of submitted ISRCs against MusicBrainz."""

import json
import os
from collections import Counter
from pathlib import Path

import duckdb
import httpx

from scripts.build_catalog import ROOT
from scripts.enrich_playlist import find_mbid


def run(contact: str) -> None:
    output = ROOT / "built/isrc-audit.json"
    features = ROOT / "built/sample-moods.parquet"
    if not features.is_file():
        features = ROOT / "built/features.parquet"
    reports = json.loads(output.read_text())["codes"] if output.is_file() else {}
    with duckdb.connect() as con:
        columns = con.read_parquet(str(features)).columns
        code = "submitted_isrc" if "submitted_isrc" in columns else "isrc"
        rows = con.execute(
            f"""
            WITH candidates AS (
                SELECT {code} AS isrc, list_sort(list(DISTINCT mbid::VARCHAR)) AS mbids
                FROM read_parquet(?) WHERE {code} IS NOT NULL GROUP BY {code}
            ), selection AS (
                SELECT *, len(mbids) > 1 AS disputed,
                    row_number() OVER (PARTITION BY len(mbids) > 1 ORDER BY md5(isrc)) AS rank
                FROM candidates
            )
            SELECT isrc, mbids FROM selection WHERE rank <= CASE WHEN disputed THEN 12 ELSE 36 END
            ORDER BY disputed DESC, rank
            """,
            [str(features)],
        ).fetchall()

    with httpx.Client(headers={"User-Agent": f"DQueue/0.1 ({contact})"}, timeout=8) as client:
        for isrc, submitted in rows:
            cached = reports.get(isrc)
            if cached and cached["status"] != "unavailable":
                continue
            try:
                mbid, resolution = find_mbid(client, isrc)
                status = {"unmatched": "absent", "ambiguous": "ambiguous"}.get(resolution)
                status = status or ("confirmed" if submitted == [mbid] else "different")
            except (httpx.HTTPError, ValueError):
                mbid, status = None, "unavailable"
            reports[isrc] = {"submitted": submitted, "matched_mbid": mbid, "status": status}
            save(output, reports)


def save(output: Path, reports: dict) -> None:
    report = {
        "selection": "12 disputed and 36 single-claim sample ISRCs, ordered by MD5 in each group",
        "counts": dict(Counter(row["status"] for row in reports.values())),
        "codes": reports,
    }
    temporary = output.with_suffix(".next.json")
    temporary.write_text(json.dumps(report, indent=2) + "\n")
    temporary.replace(output)


if __name__ == "__main__":
    contact = os.environ.get("DQUEUE_DATA_CONTACT")
    if not contact:
        raise SystemExit("Configure DQUEUE_DATA_CONTACT with a contact email or URL.")
    run(contact)
