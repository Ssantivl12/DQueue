"""Build a compact, sorted ISRC index for the personal APK from the local catalog."""

import sys
from pathlib import Path

import duckdb

from dqueue.catalog import MOODS, catalog_root


def build(root: Path, target: Path) -> int:
    flags = " + ".join(
        f"IF(f.{name} BETWEEN 0.75 AND 1, {1 << bit}, 0)" for bit, name in enumerate(MOODS)
    )
    scores = ", ".join(
        f"IF(f.{name} BETWEEN 0 AND 1, 1 + round(254 * f.{name}), 0)"
        for name in ("aggressive", "happy", "party", "relaxed", "sad")
    )
    with duckdb.connect(config={"threads": "2", "memory_limit": "800MB"}) as db:
        for table, file in (
            ("codes", "isrc"),
            ("features", "features"),
            ("redirects", "feature-redirects"),
        ):
            db.read_parquet(str(root / f"{file}.parquet")).create_view(table)
        rows = db.execute(f"""
            SELECT i.isrc, IF(f.tempo > 0, least(round(f.tempo), 255), 0),
                   round(f.ab_loudness * 254), round(f.onset_rate * 10), {flags}, {scores}
            FROM codes i LEFT JOIN redirects r ON i.mbid = r.mbid
            JOIN features f ON f.mbid = coalesce(r.old_mbid, i.mbid)
            WHERE regexp_full_match(i.isrc, '[A-Z]{{2}}[A-Z0-9]{{3}}[0-9]{{7}}')
            ORDER BY i.isrc
        """)
        target.parent.mkdir(parents=True, exist_ok=True)
        previous = ""
        with target.open("wb") as out:
            while batch := rows.fetchmany(20000):
                for code, tempo, level, onset, moods, *levels in batch:
                    if code <= previous:
                        raise ValueError("Expected unique, sorted ISRCs")
                    previous = code
                    out.write(code.encode("ascii"))
                    out.write(
                        bytes(
                            (
                                int(tempo),
                                min(255, int(level) + 1) if level is not None else 0,
                                min(255, int(onset) + 1) if onset is not None else 0,
                                moods,
                                *map(int, levels),
                            )
                        )
                    )
            return out.tell() // 21


if __name__ == "__main__":
    print("ISRCs:", build(catalog_root(), Path(sys.argv[1])))
