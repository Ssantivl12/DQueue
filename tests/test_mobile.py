import hashlib
import sqlite3

import pytest
from fastapi.testclient import TestClient

from dqueue.main import create_app as desktop_app
from dqueue.mobile import create_app


@pytest.mark.parametrize("factory", [create_app, desktop_app], ids=["receiver", "desktop"])
def test_mobile_sync_is_private_and_idempotent(tmp_path, monkeypatch, factory):
    path = tmp_path / "phone.sqlite3"
    event = {
        "id": "a" * 32,
        "session": "b" * 32,
        "revision": 3,
        "pass_number": 1,
        "kind": "direction",
        "direction": "calma",
        "automatic": 2,
    }
    url = "/api/mobile/events"
    data = {"events": [event]}
    monkeypatch.delenv("DQUEUE_SYNC_TOKEN", raising=False)
    assert TestClient(factory(path)).post(url, json=data).status_code == 503
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test-key")
    client = TestClient(factory(path))
    assert client.post(url, json=data).status_code == 401
    headers = {"authorization": "Bearer test-key"}
    for _ in range(2):
        response = client.post(url, json=data, headers=headers)
        assert response.json() == {"accepted": [event["id"]]}
    assert (
        client.post(
            url, json={"events": [{**event, "spotify_uri": "any"}]}, headers=headers
        ).status_code
        == 422
    )
    conflict = {"events": [{**event, "id": "e" * 32}, {**event, "direction": "energia"}]}
    assert client.post(url, json=conflict, headers=headers).status_code == 409
    with sqlite3.connect(path) as db:
        assert db.execute("select count(*) from mobile_events").fetchone() == (1,)
        if factory is desktop_app:
            assert db.execute("select count(*) from sessions").fetchone() == (0,)
        else:
            tables = db.execute("select name from sqlite_master where type='table'").fetchall()
            assert tables == [("mobile_events",)]


def test_independent_mobile_accounts(tmp_path, monkeypatch):
    registry = tmp_path / "users"
    registry.mkdir()
    monkeypatch.setenv("DQUEUE_SYNC_USERS", str(registry))
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "disabled-fallback")
    path = tmp_path / "mobile.sqlite3"
    endpoint = "/api/mobile/events"
    event = {
        "id": "a" * 32,
        "session": "b" * 32,
        "revision": 1,
        "pass_number": 1,
        "kind": "direction",
        "direction": "seguir",
        "automatic": 0,
    }
    for name, key in [("mobile", "alice"), ("c" * 32, "bob")]:
        (registry / f"{name}.sha256").write_text(hashlib.sha256(key.encode()).hexdigest())
    client = TestClient(create_app(path))

    def send(token, /, **changes):
        return client.post(
            endpoint,
            headers={"authorization": "Bearer " + token},
            json={"events": [{**event, **changes}]},
        )

    assert send("disabled-fallback").status_code == 401
    assert send("unknown").status_code == 401
    assert (
        client.post(
            endpoint,
            headers=[("Authorization", "Bearer alice"), ("Authorization", "Bearer bob")],
            json={"events": [event]},
        ).status_code
        == 401
    )
    for field in ("user", "owner", "audio", "filename", "spotify_uri", "title", "token"):
        assert send("bob", **{field: "private"}).status_code == 422
    assert not list(tmp_path.glob("*.sqlite3"))
    for _ in range(2):
        assert send("alice", direction="energia").status_code == 200
        assert send("bob", direction="calma").status_code == 200
    assert send("bob", direction="energia").status_code == 409
    for account, value in [("mobile", "energia"), ("c" * 32, "calma")]:
        with sqlite3.connect(tmp_path / f"{account}.sqlite3") as db:
            assert db.execute(
                "select json_extract(payload, '$.direction') from mobile_events"
            ).fetchall() == [(value,)]
    assert client.get(endpoint, headers={"authorization": "Bearer bob"}).status_code == 405
    (registry / "mobile.sha256").unlink()
    client = TestClient(create_app(path))
    assert send("alice").status_code == 401
    assert send("bob", direction="calma").status_code == 200
    (registry / ("c" * 32 + ".sha256")).unlink()
    client = TestClient(create_app(path))
    assert send("disabled-fallback").status_code == 503


def test_ambiguous_or_invalid_accounts_fail_closed(tmp_path, monkeypatch):
    monkeypatch.setenv("DQUEUE_SYNC_USERS", str(tmp_path))
    key = hashlib.sha256(b"unique").hexdigest()
    (tmp_path / "mobile.sha256").write_text(key)
    for filename, digest in [("other", key), ("d" * 32, key), ("e" * 32, "invalid")]:
        file = tmp_path / f"{filename}.sha256"
        file.write_text(digest)
        with pytest.raises(ValueError):
            create_app(tmp_path / "mobile.sqlite3")
        file.unlink()


def test_receiver_serves_only_mobile_endpoints(tmp_path):
    client = TestClient(create_app(tmp_path / "phone.sqlite3"))
    assert client.get("/").json() == {"service": "DQueue", "status": "ok"}
    for url in ("/docs", "/openapi.json", "/api/spotify/status", "/api/sessions"):
        assert client.get(url).status_code == 404
    headers = {
        "origin": "http://127.0.0.1:8000",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
    }
    assert client.options("/api/mobile/events", headers=headers).status_code == 200
