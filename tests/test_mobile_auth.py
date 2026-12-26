import httpx
import pytest
from fastapi.testclient import TestClient

from dqueue import mobile_auth
from dqueue.mobile import create_app


@pytest.fixture
def client(tmp_path, monkeypatch):
    pepper = tmp_path / "salt"
    pepper.write_bytes(b"x" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_CLIENT_ID", "a" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_PEPPER_FILE", str(pepper))
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "legacy")
    return TestClient(create_app(tmp_path / "mobile.sqlite3"))


def test_two_spotify_accounts(client, tmp_path, monkeypatch):
    def exchange(data):
        assert data["client_id"] == "a" * 32 and "client_secret" not in data
        if data["grant_type"] == "authorization_code":
            assert data["redirect_uri"] == "dev.dqueue.app.spotify://callback"
            user = data["code"]
        else:
            user = data["refresh_token"]
        return httpx.Response(
            200, json={"access_token": user, "refresh_token": user, "expires_in": 3600}
        )

    monkeypatch.setattr(mobile_auth, "_post", exchange)
    monkeypatch.setattr(
        mobile_auth,
        "_profile",
        lambda u: httpx.Response(200, json={"account_id": u, "id": "same", "display_name": "same"}),
    )
    base = "/api/mobile/"
    assert client.get(base + "config").json() == {"client_id": "a" * 32}

    def login(user, refresh=False):
        body = {"refresh_token": user} if refresh else {"code": user, "code_verifier": "k" * 64}
        reply = client.post(base + "session", json=body).json()
        return reply["owner"], {"Authorization": "Bearer " + reply["sync_token"]}

    a, alice = login("alice")
    b, bob = login("bob")
    assert a != b
    event = {
        "id": "a" * 32,
        "session": "b" * 32,
        "revision": 1,
        "pass_number": 1,
        "kind": "play",
        "direction": "calma",
        "automatic": 0,
    }

    def send(headers, **changes):
        return client.post(
            base + "events", headers=headers, json={"events": [{**event, **changes}]}
        ).status_code

    for key in ("legacy", "alice", a, b):
        assert send({"Authorization": "Bearer " + key}) == 401
    assert send(alice) == 200
    assert send(bob, direction="energia") == 200
    assert send(bob, owner=a) == 422
    assert send(bob) == 409
    assert send(alice) == 200
    assert client.post(base + "logout", headers=alice).status_code == 204
    assert send(alice) == 401
    refreshed, new = login("alice", True)
    assert refreshed == a and send(new) == 200
    assert len(list(tmp_path.glob("spotify-*.sqlite3"))) == 2
    assert not (tmp_path / "mobile.sqlite3").exists()
    now = mobile_auth.time.monotonic()
    monkeypatch.setattr(mobile_auth.time, "monotonic", lambda: now + 4000)
    assert send(new) == 401


def test_reject_unverified_profiles(client, tmp_path, monkeypatch):
    url = "/api/mobile/session"
    assert client.post(url, json={"owner": "alice", "refresh_token": "test"}).status_code == 400
    assert client.post(url, json={"code_verifier": "short", "code": "test"}).status_code == 400
    monkeypatch.setattr(
        mobile_auth,
        "_post",
        lambda data: httpx.Response(200, json={"access_token": "private", "expires_in": 3600}),
    )
    for status, expected in [(200, 403), (401, 401), (429, 429), (500, 502)]:
        monkeypatch.setattr(
            mobile_auth,
            "_profile",
            lambda _, code=status: httpx.Response(
                code, json={"id": "mutable", "display_name": "private"}
            ),
        )
        r = client.post(url, json={"refresh_token": "test"})
        assert r.status_code == expected and "private" not in r.text
    assert not list(tmp_path.glob("*.sqlite3"))
