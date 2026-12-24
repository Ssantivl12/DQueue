import sqlite3

from fastapi.testclient import TestClient

from dqueue.mobile import create_app


def test_mobile_sync_is_private_and_idempotent(tmp_path, monkeypatch):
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
    assert TestClient(create_app(path)).post(url, json=data).status_code == 503
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "test-key")
    client = TestClient(create_app(path))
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
        assert db.execute("select name from sqlite_master where type='table'").fetchall() == [
            ("mobile_events",)
        ]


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
