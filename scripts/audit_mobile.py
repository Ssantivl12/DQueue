"""Read-only operator check. No account names, track identifiers, tokens or raw events."""

import json
import sqlite3
import sys
from contextlib import closing
from itertools import groupby
from pathlib import Path


def review_summary(db: sqlite3.Connection) -> dict:
    # A later edit can arrive first. Count only the last rating of each pass.
    row = db.execute("""
        WITH ratings AS (
            SELECT json_extract(payload,'$.satisfaction') AS satisfaction,
                   json_extract(payload,'$.effort') AS effort,
                   json_extract(payload,'$.corrections') AS corrections,
                   json_extract(payload,'$.automatic') AS automatic,
                   row_number() OVER (
                       PARTITION BY session,json_extract(payload,'$.pass_number')
                       ORDER BY revision DESC,json_extract(payload,'$.occurred_at') DESC,id DESC
                   ) AS recency
            FROM mobile_events
            WHERE json_extract(payload,'$.kind')='review'
        )
        SELECT count(*),round(avg(satisfaction),2),round(avg(effort),2),
               count(CASE WHEN automatic>0 THEN corrections END),
               round(10.0*sum(CASE WHEN automatic>0 THEN corrections END) /
                     sum(CASE WHEN corrections IS NOT NULL THEN automatic END),2)
        FROM ratings WHERE recency=1 AND satisfaction BETWEEN 1 AND 5 AND effort BETWEEN 1 AND 5
    """).fetchone()
    return dict(
        zip(
            ("rated_passes", "satisfaction", "effort", "with_corrections", "corrections_per_ten"),
            row,
            strict=True,
        )
    )


def inspect_database(path: Path) -> dict:
    if not path.is_file() or path.is_symlink() or path.stat().st_nlink != 1:
        raise ValueError("Invalid database path")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        result = {
            "integrity": db.execute("PRAGMA integrity_check").fetchone() == ("ok",),
            "foreign_key_errors": len(db.execute("PRAGMA foreign_key_check").fetchall()),
        }
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if path.name == "recordings-v1.sqlite3":
            result["recordings"] = db.execute("SELECT count(*) FROM research").fetchone()[0]
            result["reviews_by_publication"] = dict(
                db.execute("SELECT published,count(*) FROM reviews GROUP BY published")
            )
            pending = patched = 0
            inconsistent = db.execute("""
                SELECT count(*) FROM reviews v LEFT JOIN research r USING(key)
                WHERE v.published=1 AND r.key IS NULL
            """).fetchone()[0]
            fields = ("tempo", "ab_loudness", "onset_rate", "tags")
            rows = db.execute("""
                SELECT r.key,r.missing,r.revision,r.patch,v.revision,v.evidence
                FROM research r LEFT JOIN reviews v ON v.key=r.key AND v.published=1
                ORDER BY r.key,v.revision
            """)
            for _, changes in groupby(rows, key=lambda row: row[0]):
                replay, last = {}, 0
                for _, mask, revision, raw, number, evidence in changes:
                    if number is None:
                        continue
                    last = number
                    for field, value in json.loads(evidence)["values"].items():
                        if value is None:
                            replay.pop(field, None)
                        else:
                            replay[field] = value
                patch = json.loads(raw)
                pending += any(mask & (1 << i) and k not in patch for i, k in enumerate(fields))
                patched += bool(patch)
                inconsistent += last != revision or replay != patch
            result.update(pending=pending, patched=patched, inconsistent=inconsistent)
        else:
            result["event_table"] = "mobile_events" in tables
            for table in ("mobile_events", "feelings", "library_maps", "shared_queue"):
                if table in tables:
                    result[table] = db.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
            if "mobile_events" in tables:
                result["reviews"] = review_summary(db)
                result["event_sources"] = dict(
                    db.execute("""
                    SELECT CASE json_extract(payload,'$.surface')
                        WHEN 'web' THEN 'web' WHEN 'android' THEN 'android'
                        WHEN 'local' THEN 'local' ELSE 'legacy' END, count(*)
                    FROM mobile_events WHERE coalesce(json_extract(payload,'$.phase'),'')!='result' GROUP BY 1""")
                )
                result["last_received"] = db.execute(
                    "SELECT max(received_at) FROM mobile_events"
                ).fetchone()[0]
            if "coverage" in tables:
                result["coverage"] = db.execute("""
                    SELECT complete,received,json_extract(summary,'$.total'),
                        json_extract(summary,'$.acoustic'),json_extract(summary,'$.full'),
                        json_extract(summary,'$.labels') FROM coverage ORDER BY complete DESC
                """).fetchall()
        return result


def audit(directory: Path) -> dict:
    return {
        "accounts": [inspect_database(f) for f in directory.glob("spotify-*.sqlite3")],
        "shared": inspect_database(directory / "recordings-v1.sqlite3"),
    }


if __name__ == "__main__":
    print(json.dumps(audit(Path(sys.argv[1])), indent=2))
