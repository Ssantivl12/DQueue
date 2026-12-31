"""Read-only aggregates. Private review text requires --comments and one account database."""

import json
import sqlite3
import sys
from contextlib import closing
from itertools import groupby
from pathlib import Path


def song_fit_summary(db: sqlite3.Connection) -> dict:
    row = db.execute("""
        WITH marks AS (
            SELECT json_extract(payload,'$.rating') AS rating,
                   row_number() OVER (
                       PARTITION BY session,json_extract(payload,'$.pass_number'),json_extract(payload,'$.track')
                       ORDER BY revision DESC,json_extract(payload,'$.occurred_at') DESC,id DESC
                   ) AS recency
            FROM mobile_events WHERE json_extract(payload,'$.kind')='song_fit'
        )
        SELECT count(CASE WHEN rating='like' THEN 1 END),
               count(CASE WHEN rating='dislike' THEN 1 END)
        FROM marks WHERE recency=1
    """).fetchone()
    return dict(zip(('fit', 'not_fit'), row, strict=True))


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


def review_comments(path: Path) -> list[dict]:
    """Explicit private inspection of the latest comment on each rated pass."""
    if not path.is_file() or path.is_symlink() or path.stat().st_nlink != 1:
        raise ValueError("Invalid database path")
    with closing(sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        rows = db.execute("""
            WITH ratings AS (
                SELECT session, revision, received_at,
                       json_extract(payload,'$.pass_number') AS pass_number,
                       json_extract(payload,'$.current') AS current_track,
                       json_extract(payload,'$.language') AS language,
                       json_extract(payload,'$.direction') AS direction,
                       json_extract(payload,'$.satisfaction') AS satisfaction,
                       json_extract(payload,'$.effort') AS effort,
                       json_extract(payload,'$.comment') AS comment,
                       row_number() OVER (
                           PARTITION BY session,json_extract(payload,'$.pass_number')
                           ORDER BY revision DESC,json_extract(payload,'$.occurred_at') DESC,id DESC
                       ) AS recency
                FROM mobile_events WHERE json_extract(payload,'$.kind')='review'
            )
            SELECT session,pass_number,revision,received_at,current_track,language,
                   direction,satisfaction,effort,comment FROM ratings
            WHERE recency=1 AND comment IS NOT NULL AND comment!=''
            ORDER BY received_at,session,pass_number
        """).fetchall()
    fields = ("session", "pass_number", "revision", "received_at", "current_track",
              "language", "direction", "satisfaction", "effort", "comment")
    return [dict(zip(fields, row, strict=True)) for row in rows]


def skip_summary(db: sqlite3.Connection) -> dict:
    # Intent and result are separate records; only the result represents the action.
    row = db.execute("""
        WITH skips AS (
            SELECT json_extract(payload,'$.position_ms') AS position,
                   json_extract(payload,'$.duration_ms') AS duration
            FROM mobile_events
            WHERE json_extract(payload,'$.kind') IN ('skip','remote_next')
              AND coalesce(json_extract(payload,'$.phase'),'') != 'intent'
              AND (json_extract(payload,'$.outcome') IN ('applied','sent')
                   OR (json_extract(payload,'$.phase') IS NULL
                       AND json_extract(payload,'$.outcome') IS NULL))
        ), samples AS (
            SELECT *, CASE WHEN typeof(position)='integer' AND typeof(duration)='integer'
                AND duration>0 AND position BETWEEN 0 AND duration THEN 1 ELSE 0 END AS measured
            FROM skips
        )
        SELECT count(*), coalesce(sum(measured),0),
               count(CASE WHEN measured AND position<=5000 THEN 1 END),
               count(CASE WHEN measured AND duration-position<=5000 THEN 1 END),
               round(avg(CASE WHEN measured THEN position / 1000.0 END),2),
               round(min(CASE WHEN measured THEN position / 1000.0 END),2),
               round(max(CASE WHEN measured THEN position / 1000.0 END),2),
               round(avg(CASE WHEN measured THEN 100.0 * position / duration END),2)
        FROM samples
    """).fetchone()
    total, measured, first, last, mean_seconds, min_seconds, max_seconds, mean_percent = row
    return {
        "successful": total,
        "measured": measured,
        "missing": total - measured,
        "measured_percent": round(100 * measured / total, 2) if total else None,
        "first_5s": first,
        "last_5s": last,
        "position_seconds_mean": mean_seconds,
        "position_seconds_min": min_seconds,
        "position_seconds_max": max_seconds,
        "position_percent_mean": mean_percent,
    }


def listening_summary(db: sqlite3.Connection) -> dict:
    starts, unique_tracks = db.execute("""
        SELECT count(*), count(DISTINCT json_extract(payload,'$.track_key'))
        FROM mobile_events
        WHERE json_extract(payload,'$.kind')='started'
          AND json_extract(payload,'$.outcome')='applied'
    """).fetchone()
    rows = db.execute("""
        SELECT session, json_extract(payload,'$.pass_number'),
               json_extract(payload,'$.kind'), json_extract(payload,'$.track'),
               json_extract(payload,'$.current'), json_extract(payload,'$.track_key'),
               json_extract(payload,'$.previous'), revision, json_extract(payload,'$.end_signal')
        FROM mobile_events
        WHERE json_extract(payload,'$.kind') IN (
            'finish','skip','remote_next','remote_previous','play','previous','restart','replay'
        )
          AND coalesce(json_extract(payload,'$.phase'),'') != 'intent'
          AND coalesce(json_extract(payload,'$.outcome'),'applied') IN ('applied','sent')
        ORDER BY session, json_extract(payload,'$.pass_number'), revision,
                 coalesce(json_extract(payload,'$.occurred_at'),unixepoch(received_at)*1000),
                 CASE json_extract(payload,'$.kind') WHEN 'finish' THEN 0 ELSE 1 END, id
    """)
    completed = longest = identified = by_transition = by_player = 0
    passes_with_completions = passes_with_fingerprints = 0
    for _, events in groupby(rows, key=lambda row: row[:2]):
        streak = 0
        expected = None
        pass_completed = pass_identified = False
        finish_transition = None
        for _, _, kind, track, current, fingerprint, previous, revision, signal in events:
            if kind == "finish":
                completed += 1
                by_player += signal == "player"
                by_transition += signal == "transition"
                has_fingerprint = (
                    isinstance(fingerprint, str)
                    and len(fingerprint) == 64
                    and all(character in "0123456789abcdef" for character in fingerprint)
                )
                identified += has_fingerprint
                pass_identified |= has_fingerprint
                streak = streak + 1 if track is not None and track == expected else 1
                longest = max(longest, streak)
                expected = current
                pass_completed = True
                finish_transition = (revision, track, current)
            elif kind == "play" and finish_transition == (revision, previous, current):
                # Advancing automatically emits a play alongside finish for the
                # same revision. It confirms that transition without breaking a streak.
                finish_transition = None
            else:
                streak = 0
                expected = None
                finish_transition = None
        passes_with_completions += pass_completed
        passes_with_fingerprints += pass_completed and pass_identified
    return {"observed_starts": starts, "distinct_started_fingerprints": unique_tracks,
            "completed": completed, "by_player": by_player, "by_transition": by_transition,
            "unspecified_end": completed - by_player - by_transition,
            "with_track_fingerprint": identified,
            "fingerprint_coverage_percent": round(100 * identified / completed, 2)
            if completed else None,
            "passes_with_completions": passes_with_completions,
            "passes_with_fingerprints": passes_with_fingerprints,
            "pass_fingerprint_coverage_percent": round(
                100 * passes_with_fingerprints / passes_with_completions, 2
            ) if passes_with_completions else None,
            "longest_streak": longest}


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
                result["song_fits"] = song_fit_summary(db)
                result["skips"] = skip_summary(db)
                result["listening"] = listening_summary(db)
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
    if len(sys.argv) == 3 and sys.argv[1] == "--comments":
        print(json.dumps(review_comments(Path(sys.argv[2])), indent=2, ensure_ascii=False))
    elif len(sys.argv) == 2:
        print(json.dumps(audit(Path(sys.argv[1])), indent=2))
    else:
        raise SystemExit("Uso: audit_mobile.py DIRECTORIO | --comments BASE_DE_CUENTA")
