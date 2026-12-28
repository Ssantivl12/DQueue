"""Local evidence for independent sessions. All writes use the session transaction."""

import json
import sqlite3
from collections import defaultdict

from pydantic import BaseModel, Field

from .sequence import Action, Occurrence, Period, Session, SimilarityGraph

ALGORITHM = "graph-v4"


class Review(BaseModel):
    pass_number: int = Field(ge=1, strict=True)
    satisfaction: int = Field(ge=1, le=5, strict=True)
    effort: int = Field(ge=1, le=5, strict=True)
    corrections: int | None = Field(default=None, ge=0, strict=True)


def initialize(db: sqlite3.Connection) -> None:
    db.execute("BEGIN IMMEDIATE")
    fields = {row[1] for row in db.execute("PRAGMA table_info(ratings)")}
    if fields and "pass_number" not in fields:
        db.execute("ALTER TABLE ratings RENAME TO legacy_ratings")
    db.execute("""CREATE TABLE IF NOT EXISTS ratings (
        session TEXT, pass_number INTEGER, occurrence INTEGER, song TEXT, placement TEXT,
        PRIMARY KEY(session, pass_number, occurrence))""")
    if fields and "pass_number" not in fields:
        db.execute("""INSERT INTO ratings SELECT session, 0, occurrence, song, placement
                      FROM legacy_ratings""")
        db.execute("DROP TABLE legacy_ratings")
    db.execute("""CREATE TABLE IF NOT EXISTS listens (
        session TEXT, pass_number INTEGER, occurrence INTEGER,
        previous_id INTEGER, previous_recording TEXT, recording TEXT,
        direction TEXT, origin TEXT, period TEXT, energy REAL, outcome TEXT,
        revision INTEGER, algorithm TEXT,
        PRIMARY KEY(session, pass_number, occurrence))""")
    if "position_seconds" not in {row[1] for row in db.execute("PRAGMA table_info(listens)")}:
        db.execute("ALTER TABLE listens ADD COLUMN position_seconds REAL")
    db.execute("""CREATE TABLE IF NOT EXISTS reviews (
        session TEXT, pass_number INTEGER, revision INTEGER, satisfaction INTEGER,
        effort INTEGER, corrections INTEGER, automatic INTEGER,
        PRIMARY KEY(session, pass_number))""")
    db.execute("""CREATE TABLE IF NOT EXISTS labels (
        session TEXT, occurrence INTEGER, recording TEXT, energy TEXT,
        PRIMARY KEY(session, occurrence))""")
    db.execute("""CREATE TABLE IF NOT EXISTS ambiences (
        session TEXT, occurrence INTEGER, recording TEXT, names TEXT,
        PRIMARY KEY(session, occurrence))""")


def forget(db: sqlite3.Connection, session_id: str) -> None:
    for table in ("ratings", "listens", "labels", "ambiences", "reviews"):
        db.execute(f"DELETE FROM {table} WHERE session=?", (session_id,))


def label(db: sqlite3.Connection, session: Session, command: Action) -> None:
    if not command.id or command.id != session.current_id:
        raise ValueError("Elige la pista actual.")
    if command.kind == "ambience":
        if command.ambiences is None:
            raise ValueError("Indica los ambientes.")
        table, value = "ambiences", json.dumps(command.ambiences) if command.ambiences else None
    else:
        if not command.energy:
            raise ValueError("Elige la intensidad de la pista actual.")
        table, value = "labels", command.energy if command.energy != "auto" else None
    track = session.tracks[command.id - 1]
    if track.recording_id:
        db.execute(f"DELETE FROM {table} WHERE recording=?", (track.recording_id,))
    else:
        db.execute(f"DELETE FROM {table} WHERE session=? AND occurrence=?", (session.id, track.id))
    if value:
        db.execute(
            f"INSERT INTO {table} VALUES (?,?,?,?)",
            (session.id, track.id, track.recording_id, value),
        )


def graph_for(
    db: sqlite3.Connection, session: Session, period: Period | None, *, external: bool = False
) -> SimilarityGraph:
    graph = SimilarityGraph()
    ids = defaultdict(list)
    for t in session.tracks:
        if t.recording_id:
            ids[t.recording_id].append(t.id)
    for owner, occurrence, recording, energy in db.execute("SELECT * FROM labels"):
        if recording:
            for i in ids.get(recording, ()):
                graph.labels[i] = energy
        elif owner == session.id:
            graph.labels[occurrence] = energy
    single_ambience = {}
    for owner, occurrence, recording, names in db.execute("SELECT * FROM ambiences"):
        values = json.loads(names)
        if recording:
            if len(values) == 1:
                single_ambience[recording] = values[0]
            for i in ids.get(recording, ()):
                graph.ambiences[i] = values
        elif owner == session.id:
            graph.ambiences[occurrence] = values

    if external:
        return graph

    graph.recent.update(
        row[0]
        for row in db.execute(
            """
        SELECT recording FROM listens WHERE outcome='finished' AND recording IS NOT NULL
        AND NOT (session=? AND pass_number=?) ORDER BY rowid DESC LIMIT 50""",
            (session.id, session.pass_number),
        )
    )

    by_ambience = defaultdict(list)
    for a, b, mode, total, votes in db.execute("""
        SELECT previous_recording, recording, direction,
               sum(CASE placement WHEN 'like' THEN 1 ELSE -1 END), count(*)
        FROM ratings JOIN listens USING (session, pass_number, occurrence)
        WHERE placement IS NOT NULL AND previous_recording IS NOT NULL AND recording IS NOT NULL
        GROUP BY previous_recording, recording, direction"""):
        if a in ids and b in ids:
            graph.placement[a, b, mode] = 0.18 * total / (votes + 2)
        if a != b and a in single_ambience and b in single_ambience:
            by_ambience[single_ambience[a], single_ambience[b], mode].append(total / votes)

    for key, judgments in by_ambience.items():
        if len(judgments) >= 3:
            graph.ambience_votes[key] = 0.03 * sum(judgments) / len(judgments)

    if period:
        result = db.execute(
            """
            SELECT avg(strength) FROM (
                SELECT l.recording, avg(CASE labels.energy WHEN 'calma' THEN -1.0
                    WHEN 'energia' THEN 1.0 ELSE l.energy END) AS strength
                FROM listens l LEFT JOIN labels ON l.recording=labels.recording
                WHERE l.period=? AND l.origin IN ('chosen', 'queued') AND l.outcome='finished'
                  AND l.recording IS NOT NULL AND NOT (l.session=? AND l.pass_number=?)
                GROUP BY l.recording
            ) HAVING count(strength) >= 3""",
            (period, session.id, session.pass_number),
        ).fetchone()
        if result:
            graph.period_bias = 0.04 * result[0]
    return graph


def record_change(
    db: sqlite3.Connection,
    session: Session,
    command: Action,
    previous: Occurrence | None,
    queued: int | None,
    graph: SimilarityGraph,
) -> None:
    current = session.current_id
    if current == (previous.id if previous else None):
        return
    if previous:
        restart = command.kind == "restart"
        db.execute(
            """UPDATE listens SET outcome=?, position_seconds=?
                      WHERE session=? AND pass_number=? AND occurrence=?""",
            (
                "interrupted" if restart else session.history[-1].action,
                command.position_seconds,
                session.id,
                session.pass_number - int(restart),
                previous.id,
            ),
        )
    if current is None:
        return
    track = session.tracks[current - 1]
    origin = (
        "chosen"
        if command.kind == "play" and command.id
        else ("queued" if queued == current else "automatic")
    )
    db.execute(
        """INSERT INTO listens (
        session, pass_number, occurrence, previous_id, previous_recording, recording,
        direction, origin, period, energy, revision, algorithm
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            session.id,
            session.pass_number,
            current,
            previous.id if previous else None,
            previous.recording_id if previous else None,
            track.recording_id,
            session.direction,
            origin,
            command.period,
            graph.energy(track),
            session.revision,
            ALGORITHM,
        ),
    )


def pass_summary(db: sqlite3.Connection, session: Session) -> dict:
    key = (session.id, session.pass_number)
    count, automatic, skipped, redirected = db.execute(
        """
        SELECT count(*), count(*) FILTER (WHERE origin='automatic'),
               count(*) FILTER (WHERE outcome='skipped'),
               count(*) FILTER (WHERE outcome='redirected')
        FROM listens WHERE session=? AND pass_number=?""",
        key,
    ).fetchone()
    return {
        "pass_number": session.pass_number,
        "selections": count,
        "automatic": automatic,
        "skipped": skipped,
        "redirected": redirected,
    }


def reviews(db: sqlite3.Connection, session: Session) -> list[dict]:
    db.row_factory = sqlite3.Row
    rows = db.execute(
        """
        SELECT pass_number, revision, satisfaction, effort, corrections, automatic,
               round(10.0 * corrections / nullif(automatic, 0), 2) AS corrections_per_ten
        FROM reviews WHERE session=? ORDER BY pass_number""",
        (session.id,),
    )
    return [dict(row) for row in rows]


def save_review(db: sqlite3.Connection, session: Session, review: Review) -> None:
    summary = pass_summary(db, session)
    if not summary["selections"]:
        raise ValueError("Elige una pista antes de valorar la pasada.")
    if review.corrections is not None and review.corrections > summary["automatic"]:
        raise ValueError("Hay más correcciones que elecciones automáticas.")
    db.execute(
        """INSERT INTO reviews VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(session,pass_number) DO UPDATE SET revision=excluded.revision,
        satisfaction=excluded.satisfaction, effort=excluded.effort,
        corrections=excluded.corrections, automatic=excluded.automatic""",
        (
            session.id,
            session.pass_number,
            session.revision,
            review.satisfaction,
            review.effort,
            review.corrections,
            summary["automatic"],
        ),
    )


def evidence(db: sqlite3.Connection, session: Session) -> dict:
    db.row_factory = sqlite3.Row
    listens = db.execute(
        """SELECT l.*, r.song, r.placement FROM listens l
        LEFT JOIN ratings r USING(session,pass_number,occurrence)
        WHERE l.session=? ORDER BY l.revision""",
        (session.id,),
    )
    unattached = db.execute(
        """SELECT r.* FROM ratings r
        LEFT JOIN listens l USING(session,pass_number,occurrence)
        WHERE r.session=? AND l.session IS NULL""",
        (session.id,),
    )
    graph = graph_for(db, session, None)
    return {
        "reviews": reviews(db, session),
        "current_pass": pass_summary(db, session),
        "listens": [dict(row) for row in listens],
        "ratings_without_context": [dict(row) for row in unattached],
        "energy_labels": graph.labels,
        "ambiences": graph.ambiences,
    }
