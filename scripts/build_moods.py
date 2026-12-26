"""Reduce verified high-level AcousticBrainz shards to per-recording medians."""

import csv
import json
import math
import re
from pathlib import Path
from tempfile import TemporaryDirectory

import duckdb
from pydantic_core import from_json

from scripts.build_catalog import MOODS, members, verified
from scripts.fetch_catalog import HIGH

ENTRY = re.compile(r"([0-9a-fA-F-]{36})-([0-9]+)\.json")


def prediction(item: dict, mood: str):
    try:
        v = item["highlevel"][f"mood_{mood}"]["all"][mood]
    except (KeyError, TypeError):
        return None
    if type(v) in (float, int) and math.isfinite(v) and 0 <= v <= 1:
        return v
    return None


def stage(root: Path, source: Path) -> Path:
    digest = verified(source, root / "raw/acousticbrainz-high.sha256")
    out = root / "built/high"
    out.mkdir(parents=True, exist_ok=True)
    dest = out / f"{digest}.parquet"
    if dest.exists():
        return dest
    with TemporaryDirectory(dir=out) as folder:
        table = Path(folder) / "moods.csv"
        saved = Path(folder) / "moods.parquet"
        with members(source) as archive, table.open("w", encoding="ascii", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(["mbid", "offset_id", *MOODS])
            for member in archive:
                archive.members.clear()
                match = ENTRY.fullmatch(member.name.rsplit("/", 1)[-1])
                if not member.isfile() or not match:
                    continue
                item = from_json(archive.extractfile(member).read(), allow_inf_nan=True)
                writer.writerow([*match.groups(), *(prediction(item, mood) for mood in MOODS)])
        with duckdb.connect(config={"threads": 2, "memory_limit": "900MB"}) as con:
            columns = ",".join(f"{name}::FLOAT AS {name}" for name in MOODS)
            con.execute(
                f"""
                COPY (SELECT mbid::UUID AS mbid, offset_id::INTEGER AS offset_id, {columns}
                      FROM read_csv(?, all_varchar=true, header=true)
                      WHERE try_cast(mbid AS UUID) IS NOT NULL
                      ORDER BY mbid, offset_id)
                TO '{saved}' (FORMAT parquet, compression zstd)
            """,
                [str(table)],
            )
        saved.replace(dest)
    print(f"Reduced {source.name}", flush=True)
    return dest


def consolidate(root: Path, shards: list[Path]) -> dict:
    out = root / "built"
    staging = out / "moods.next.parquet"
    with (
        duckdb.connect(config={"threads": 2, "memory_limit": "1400MB"}) as con,
        TemporaryDirectory(dir=out) as folder,
    ):
        con.read_parquet([str(p) for p in shards]).create_view("raw_moods")
        unique = ",".join(f"if(min({m})=max({m}),min({m}),NULL) AS {m}" for m in MOODS)
        medians = ",".join(f"median({m}) AS {m}" for m in MOODS)
        disputed = " OR ".join(f"(min({m}) < .75 AND max({m}) >= .75)" for m in MOODS)
        for prefix in "0123456789abcdef":
            path = Path(folder) / f"{prefix}.parquet"
            con.execute(f"""
              COPY (WITH observations AS (
                 SELECT mbid,offset_id,{unique} FROM raw_moods
                 WHERE mbid BETWEEN '{prefix}0000000-0000-0000-0000-000000000000'::UUID
                     AND '{prefix}fffffff-ffff-ffff-ffff-ffffffffffff'::UUID
                 GROUP BY mbid,offset_id
              ) SELECT mbid,{medians},count(*) AS submissions,({disputed}) AS disputed
                FROM observations GROUP BY mbid ORDER BY mbid)
              TO '{path}' (FORMAT parquet, compression zstd)
            """)
        con.execute(
            f"COPY (SELECT * FROM read_parquet('{folder}/*.parquet')) TO '{staging}' (FORMAT parquet, compression zstd)"
        )
        records, submissions, conflicts = con.execute(
            """
            SELECT count(*), sum(submissions), count(*) FILTER(WHERE disputed)
            FROM read_parquet(?)
        """,
            [str(staging)],
        ).fetchone()
        if not records:
            raise ValueError("No mood data recovered")
    result = {
        "shards": len(shards),
        "submissions": submissions,
        "recordings": records,
        "disputed": conflicts,
    }
    staging.replace(out / "moods.parquet")
    (out / "mood-report.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


def archives(root: Path) -> list[Path]:
    return [root / "raw" / f"{HIGH}-{i}.tar.zst" for i in range(30)]
