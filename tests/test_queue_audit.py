import sqlite3
from contextlib import closing

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from dqueue.mobile import create_app
from dqueue.mobile_queue import Exchange, exchange
from scripts.audit_mobile import inspect_database


def test_linked_attempt_and_large_indices(tmp_path, monkeypatch):
    monkeypatch.delenv("DQUEUE_MOBILE_CLIENT_ID", raising=False)
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test")
    path = tmp_path / "account.db"
    common = {
        "session": "a" * 32,
        "pass_number": 1,
        "revision": 0,
        "direction": "seguir",
        "surface": "web",
        "automatic": 0,
        "kind": "seek",
        "track": 10001,
        "current": 10001,
        "current_key": "e" * 64,
        "phase": "intent",
        "attempt": "b" * 32,
        "position_ms": 30000,
        "id": "c" * 32,
    }
    result = {**common, "id": "d" * 32, "phase": "result", "outcome": "failed"}
    headers = {"authorization": "Bearer test"}
    with TestClient(create_app(path), headers=headers) as api:
        for event in (common, result, common, result):
            reply = api.post("/api/mobile/events", json={"events": [event]})
            assert reply.status_code == 200, reply.text
            assert reply.json()["accepted"] == [event["id"]]
        for invalid in (
            {**common, "outcome": "sent"},
            {**result, "attempt": None},
            {**result, "outcome": None},
            {**common, "current_key": "spotify:track:private"},
            {**common, "track": 100001},
        ):
            assert api.post("/api/mobile/events", json={"events": [invalid]}).status_code == 422
    summary = inspect_database(path)
    assert summary["mobile_events"] == 2
    assert summary["event_sources"] == {"web": 1}
    with closing(sqlite3.connect(path)) as db:
        rows = db.execute(
            "SELECT json_extract(payload,'$.phase'),json_extract(payload,'$.attempt'),"
            "json_extract(payload,'$.outcome') FROM mobile_events ORDER BY id"
        ).fetchall()
    assert rows == [("intent", "b" * 32, None), ("result", "b" * 32, "failed")]


def test_event_delivery_reorder_restart_and_failed_batch(tmp_path, monkeypatch):
    monkeypatch.delenv("DQUEUE_MOBILE_CLIENT_ID", raising=False)
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test")
    path = tmp_path / "account.db"
    headers = {"authorization": "Bearer test"}
    endpoint = "/api/mobile/events"
    base = {
        "session": "a" * 32,
        "pass_number": 1,
        "direction": "seguir",
        "surface": "android",
        "algorithm": "phone-v2",
        "kind": "skip",
        "outcome": "sent",
        "automatic": 1,
        "planned": [4, 5],
        "manual": 0,
        "previous": 1,
        "current": 2,
        "occurred_at": 100,
    }
    batch = [dict(base, revision=n, id=f"{n:032x}") for n in range(100, 0, -1)]
    for _ in range(2):
        with TestClient(create_app(path), headers=headers) as api:
            result = api.post(endpoint, json={"events": batch})
            assert result.json() == {"accepted": [e["id"] for e in batch]}
    review = dict(base, id="b" * 32, revision=101, kind="review", satisfaction=1, effort=5)
    with TestClient(create_app(path), headers=headers) as api:
        for invalid in (
            {"planned": [2]},
            {"planned": [4, 4]},
            {"corrections": 2},
            {"user": "me"},
            {"occurred_at": 0},
            {"revision": 2**80},
        ):
            data = {"events": [{**review, **invalid}]}
            assert api.post(endpoint, json=data).status_code == 422
        conflict = {"events": [review, {**batch[0], "outcome": "failed"}]}
        assert api.post(endpoint, json=conflict).status_code == 409
    with closing(sqlite3.connect(path)) as db:
        sql = "SELECT revision FROM mobile_events WHERE session=? ORDER BY revision"
        assert list(db.execute(sql, (base["session"],))) == [(i,) for i in range(1, 101)]
        assert (
            "event_history"
            in db.execute("EXPLAIN QUERY PLAN " + sql, (base["session"],)).fetchone()[3]
        )
    summary = inspect_database(path)
    assert summary["integrity"] and summary["event_sources"] == {"android": 100}
    assert base["session"] not in str(summary)
    assert summary["reviews"]["rated_passes"] == 0
    assert summary["reviews"]["corrections_per_ten"] is None
    edited = dict(
        review, id="c" * 32, revision=102, satisfaction=5, effort=1, automatic=4, corrections=1
    )
    second = dict(review, id="d" * 32, pass_number=2, revision=110, automatic=10)
    with TestClient(create_app(path), headers=headers) as api:
        assert api.post(endpoint, json={"events": [edited, second, review]}).status_code == 200
    assert inspect_database(path)["reviews"] == {
        "rated_passes": 2,
        "satisfaction": 3,
        "effort": 3,
        "with_corrections": 1,
        "corrections_per_ten": 2.5,
    }


def test_read_only_audit_replays_publications_and_retractions(tmp_path):
    path = tmp_path / "recordings-v1.sqlite3"
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE research(key TEXT, missing INTEGER, revision INTEGER, patch TEXT);
            CREATE TABLE reviews(key TEXT, revision INTEGER, evidence TEXT, published INTEGER);
            INSERT INTO research VALUES ('private', 15, 3, '{"tempo":100}');
            INSERT INTO reviews VALUES
                ('private', 1, '{"values":{"tempo":100,"tags":["happy"]}}', 1),
                ('private', 2, '{"values":{"tags":["sad"]}}', 0),
                ('private', 3, '{"values":{"tags":null}}', 1);
        """)
    before = path.read_bytes()
    summary = inspect_database(path)
    assert path.read_bytes() == before
    assert summary["inconsistent"] == 0 and summary["pending"] == 1
    assert "private" not in str(summary)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("UPDATE research SET revision=0, patch='{}'")
    assert inspect_database(path)["inconsistent"] == 1


def test_status_read_does_not_wait_for_a_reserved_writer(tmp_path):
    path = tmp_path / "account.db"
    device = "1" * 32
    exchange(path, Exchange(device=device, action="claim"))
    with closing(sqlite3.connect(path)) as writer:
        writer.execute("BEGIN IMMEDIATE")
        reply, changed = exchange(path, Exchange(device="2" * 32))
        assert reply["blocked"] and not changed
        writer.rollback()


def test_queue_history_cannot_invent_feedback(tmp_path):
    path = tmp_path / "account.db"
    device = "1" * 32
    snapshot = {
        "source": "a" * 64,
        "order": "b" * 64,
        "id": "e" * 32,
        "revision": 4,
        "pass_number": 1,
        "size": 5,
        "current_id": 4,
        "manual_queue": [],
        "upcoming": [5],
        "past": [1, 2, 3],
        "direction": "seguir",
        "skipped": [2],
        "redirected": [1],
        "finished": [3],
        "automatic": 2,
    }
    reply, changed = exchange(path, Exchange(device=device, action="claim", queue=snapshot))
    assert changed and reply["queue"]["automatic"] == 2
    assert exchange(path, Exchange(device=device))[0]["queue"]["skipped"] == [2]
    large = Exchange(device=device, queue={**snapshot, "size": 10001, "upcoming": [10001]})
    assert large.queue.upcoming == [10001]
    for changes in ({"skipped": [3]}, {"finished": [5]}, {"redirected": [1, 1]}):
        with pytest.raises(ValidationError):
            Exchange(device=device, queue={**snapshot, **changes})


def test_skip_timing_validation_and_aggregate(tmp_path, monkeypatch):
    monkeypatch.delenv("DQUEUE_MOBILE_CLIENT_ID", raising=False)
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test")
    path = tmp_path / "account.db"
    base = {
        "session": "a" * 32, "pass_number": 1, "revision": 1,
        "direction": "seguir", "automatic": 0, "kind": "skip",
    }
    def event(n, **changes):
        return {**base, "id": f"{n:032x}", **changes}

    events = [
        event(1, phase="intent", attempt="b" * 32),
        event(2, phase="result", attempt="b" * 32, outcome="sent",
              position_ms=5000, duration_ms=200000),
        event(3, kind="remote_next", outcome="applied", position_ms=195000, duration_ms=200000),
        event(4),
        event(5, outcome="failed", position_ms=1000, duration_ms=200000),
        event(6, outcome="partial"),
        event(7, kind="play", outcome="applied"),
    ]
    with TestClient(create_app(path), headers={"authorization": "Bearer test"}) as api:
        for _ in range(2):
            response = api.post("/api/mobile/events", json={"events": events})
            assert response.status_code == 200, response.text
        for changes in (
            {"position_ms": 1}, {"duration_ms": 5},
            {"position_ms": -1, "duration_ms": 5},
            {"position_ms": 6, "duration_ms": 5},
            {"position_ms": 0, "duration_ms": 0},
            {"position_ms": True, "duration_ms": 5},
            {"position_ms": 1.0, "duration_ms": 5},
            {"kind": "play", "position_ms": 1, "duration_ms": 5},
            {"kind": "seek", "position_ms": 1, "duration_ms": 5},
        ):
            assert api.post("/api/mobile/events", json={"events": [event(20, **changes)]}).status_code == 422
        assert api.post("/api/mobile/events", json={"events": [event(21, kind="seek", position_ms=5)]}).status_code == 200
    assert inspect_database(path)["skips"] == {
        "successful": 3, "measured": 2, "missing": 1, "measured_percent": 66.67,
        "first_5s": 1, "last_5s": 1,
        "position_seconds_mean": 100.0, "position_seconds_min": 5.0,
        "position_seconds_max": 195.0, "position_percent_mean": 50.0,
    }


def test_skip_summary_without_samples(tmp_path, monkeypatch):
    monkeypatch.delenv("DQUEUE_MOBILE_CLIENT_ID", raising=False)
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test")
    path = tmp_path / "account.db"
    event = {"id": "1" * 32, "session": "2" * 32, "pass_number": 1,
             "revision": 1, "direction": "seguir", "automatic": 0, "kind": "play"}
    with TestClient(create_app(path), headers={"authorization": "Bearer test"}) as api:
        assert api.post("/api/mobile/events", json={"events": [event]}).status_code == 200
    summary = inspect_database(path)["skips"]
    assert summary["successful"] == summary["measured"] == summary["missing"] == 0
    assert summary["first_5s"] == summary["last_5s"] == 0
    assert all(value is None for key, value in summary.items()
               if key not in {"successful", "measured", "missing", "first_5s", "last_5s"})
