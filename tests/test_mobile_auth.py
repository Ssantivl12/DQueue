import httpx
import pytest
from fastapi.testclient import TestClient

from dqueue import mobile_auth, mobile_library, web_sessions
from dqueue.mobile import create_app

WEB = {"Origin": web_sessions.ORIGIN, "X-DQueue-Web": "1"}
LOGIN = {"platform": "web", "code": "auth", "code_verifier": "v" * 64}
RESTORE = {"platform": "web"}
SESSION = "/api/mobile/session"
LOGOUT = "/api/mobile/logout"


@pytest.fixture
def client(tmp_path, monkeypatch):
    pepper = tmp_path / "salt"
    pepper.write_bytes(b"x" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_CLIENT_ID", "a" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_PEPPER_FILE", str(pepper))
    monkeypatch.setenv("DQUEUE_SYNC_TOKEN", "legacy")
    return TestClient(create_app(tmp_path / "mobile.sqlite3"), base_url=web_sessions.ORIGIN)


@pytest.fixture
def spotify(monkeypatch):
    requests = []

    def token(data):
        requests.append(data)
        return httpx.Response(
            200,
            json={
                "access_token": "short-lived",
                "expires_in": 3600,
                "refresh_token": "secret-rotation-" + str(len(requests)),
            },
        )

    monkeypatch.setattr(mobile_auth, "_post", token)
    monkeypatch.setattr(
        mobile_auth, "_profile", lambda _: httpx.Response(200, json={"account_id": "alice"})
    )
    return requests


def test_persistent_web_session(client, tmp_path, spotify):
    r = client.post(SESSION, headers=WEB, json=LOGIN)
    assert r.status_code == 200 and "refresh_token" not in r.json()
    assert r.headers["cache-control"] == "no-store"
    attrs = r.headers["set-cookie"].lower()
    for flag in ("secure", "httponly", "samesite=strict", "path=/", "max-age=2592000"):
        assert flag in attrs
    assert "domain=" not in attrs
    cookie = client.cookies[web_sessions.COOKIE]
    blob = (tmp_path / "web-sessions.sqlite3").read_bytes()
    for value in (
        "secret-rotation",
        cookie,
        "short-lived",
        r.json()["owner"],
        r.json()["sync_token"],
    ):
        assert value.encode() not in blob
    restarted = TestClient(create_app(tmp_path / "mobile.sqlite3"), base_url=web_sessions.ORIGIN)
    restarted.cookies.update(client.cookies)
    grants = []
    for number in (1, 2):
        renewed = restarted.post(SESSION, headers=WEB, json=RESTORE)
        assert renewed.status_code == 200 and "set-cookie" not in renewed.headers
        assert (
            renewed.json()["owner"] == r.json()["owner"] and "refresh_token" not in renewed.json()
        )
        assert spotify[-1]["refresh_token"] == f"secret-rotation-{number}"
        grants.append(renewed.json())
    phone = restarted.post(SESSION, json={"refresh_token": "android"}).json()
    assert phone["refresh_token"] and phone["owner"] == r.json()["owner"]

    def queue(grant):
        return restarted.post(
            "/api/mobile/queue",
            json={"device": "a" * 32},
            headers={"Authorization": "Bearer " + grant["sync_token"]},
        ).status_code

    assert all(queue(grant) == 200 for grant in grants)
    assert restarted.post(LOGOUT, headers=WEB).status_code == 204
    assert web_sessions.COOKIE not in restarted.cookies
    assert all(queue(grant) == 401 for grant in grants)
    assert queue(phone) == 200
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401


def test_web_requires_same_origin_and_revokes_replaced_cookie(client, spotify):
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401
    for headers in ({}, {"Origin": web_sessions.ORIGIN}, {**WEB, "Origin": "https://other.test"}):
        assert client.post(SESSION, headers=headers, json=LOGIN).status_code == 403
        assert client.post(LOGOUT, headers=headers).status_code in (401, 403)
    assert (
        client.post(SESSION, headers=WEB, json={**RESTORE, "refresh_token": "x"}).status_code == 400
    )
    assert not spotify
    assert client.post(SESSION, headers=WEB, json=LOGIN).is_success
    old = client.cookies[web_sessions.COOKIE]
    assert client.post(SESSION, headers=WEB, json=LOGIN).is_success
    assert old != client.cookies[web_sessions.COOKIE]
    client.cookies.clear()
    client.cookies.set(web_sessions.COOKIE, old)
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401


def test_web_expiry_and_account_change(client, spotify, monkeypatch):
    assert client.post(SESSION, headers=WEB, json=LOGIN).is_success
    now = web_sessions.time.time()
    monkeypatch.setattr(web_sessions.time, "time", lambda: now + web_sessions.MAX_AGE - 20)
    assert 0 < client.post(SESSION, headers=WEB, json=RESTORE).json()["expires_in"] <= 20
    monkeypatch.setattr(web_sessions.time, "time", lambda: now + web_sessions.MAX_AGE + 1)
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401
    assert client.post(SESSION, headers=WEB, json=LOGIN).is_success
    with monkeypatch.context() as patch:
        patch.setattr(mobile_auth, "_profile", lambda _: httpx.Response(503))
        assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 502
    rotation = len(spotify)
    assert client.post(SESSION, headers=WEB, json=RESTORE).is_success
    assert spotify[-1]["refresh_token"] == f"secret-rotation-{rotation}"
    monkeypatch.setattr(
        mobile_auth, "_profile", lambda _: httpx.Response(200, json={"account_id": "bob"})
    )
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401
    count = len(spotify)
    assert client.post(SESSION, headers=WEB, json=RESTORE).status_code == 401
    assert len(spotify) == count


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


def test_web_and_mobile_share_queue_but_only_one_controls_it(client, monkeypatch):
    base = "/api/mobile/"
    callbacks = []

    def exchange(data):
        callbacks.append(data["redirect_uri"])
        return httpx.Response(
            200, json={"access_token": data["code"], "refresh_token": "refresh", "expires_in": 3600}
        )

    monkeypatch.setattr(mobile_auth, "_post", exchange)
    monkeypatch.setattr(
        mobile_auth, "_profile", lambda u: httpx.Response(200, json={"account_id": u})
    )

    def login(user, **extra):
        reply = client.post(
            base + "session",
            json={"code": user, "code_verifier": "k" * 64, **extra},
            headers=WEB if extra else {},
        )
        assert reply.status_code == 200
        return {"Authorization": "Bearer " + reply.json()["sync_token"]}

    phone = login("one")
    web = login("one", platform="web")
    assert callbacks == [mobile_auth.CALLBACK, "https://dqueue.salguerosantiago.dev/web/"]
    assert phone != web
    other = login("two")
    key = "c" * 64
    encrypted = {"key": key, "data": "A" * 160, "saved": "d" * 32}
    url = base + "library"
    assert client.post(url, json=encrypted).status_code == 401
    assert client.post(url, json={**encrypted, "name": "private"}, headers=web).status_code == 422
    assert client.post(url, json=encrypted, headers=phone).json() == {"stored": True}
    assert client.post(url, json={"key": key}, headers=web).json()["data"] == encrypted["data"]
    assert client.post(url, json={"key": key}, headers=other).json()["data"] is None
    query = {"key": key, "mapped": True}
    upload = {**query, "base": 0, "mapping": "B" * 128, "data": "A" * 160}
    assert client.post(url, json={**query, "data": "X" * 120}, headers=web).status_code == 422
    assert client.post(url, json=upload, headers=web).json() == {"stored": True, "version": 1}
    assert client.post(url, json=upload, headers=phone).json() == {"stored": False, "version": 1}
    assert client.post(url, json=query, headers=phone).json()["data"] == upload["data"]
    assert client.post(url, json={**query, "known": 1}, headers=phone).json() == {"version": 1}
    assert client.post(url, json=query, headers=other).json()["version"] == 0
    request = {"device": "1" * 32}
    assert (
        client.post(base + "queue", json=request, headers=web).json()["saved"] == encrypted["saved"]
    )
    assert client.post(base + "queue", json=request, headers=other).json()["saved"] is None
    with monkeypatch.context() as patch:
        patch.setattr(mobile_library, "TTL", 0)
        assert client.post(url, json={**upload, "base": 1}, headers=web).json()["stored"]
        assert client.post(url, json=query, headers=phone).json() == {
            "version": 2,
            "data": None,
            "mapping": upload["mapping"],
        }
        assert client.post(url, json=encrypted, headers=web).is_success
        assert client.post(url, json={"key": key}, headers=phone).json()["data"] is None
    assert client.post(base + "queue", json=request, headers=phone).json()["saved"] is None
    assert (
        client.post(
            base + "session", json={"code": "one", "code_verifier": "k" * 64, "platform": "other"}
        ).status_code
        == 400
    )

    def post(auth, **extra):
        device = "a" * 32 if auth == phone else "b" * 32
        return client.post(base + "queue", headers=auth, json={"device": device, **extra})

    queue = {
        "source": "a" * 64,
        "order": "b" * 64,
        "id": "e" * 32,
        "revision": 1,
        "pass_number": 1,
        "size": 3,
        "current_id": 2,
        "manual_queue": [3],
        "upcoming": [1],
        "past": [],
        "direction": "seguir",
    }
    assert post(phone, action="claim").json()["accepted"]
    assert post(phone, queue=queue).json()["version"] == 1
    assert post(other).json()["queue"] is None
    assert post(web, action="claim").json()["blocked"]
    assert not post(web, base=1, queue={**queue, "direction": "energia"}).json()["accepted"]
    assert post(web, action="take").json()["queue"]["manual_queue"] == [3]
    assert not post(phone, base=1, queue=queue).json()["accepted"]
    assert not post(web, base=0, queue=queue).json()["accepted"]
    for changes in ({"upcoming": [3]}, {"current_id": 4}, {"title": "unexpected"}):
        assert post(web, base=1, queue={**queue, **changes}).status_code == 422
    assert post(web, base=1, queue={**queue, "direction": "calma"}).json()["version"] == 2
    assert post(phone).json()["queue"]["direction"] == "calma"
    assert not post(web, action="release").json()["blocked"]
    assert client.post(base + "logout", headers=WEB).status_code == 204
    assert post(web).status_code == 401
    assert post(phone, base=2, action="claim").json()["accepted"]


def test_library_map_survives_restart_without_metadata(tmp_path):
    database = tmp_path / "spotify-user.sqlite3"
    query = {"key": "b" * 64, "mapped": True}
    value = mobile_library.Library(**query, base=0, mapping="M" * 96, data="XYZ" * 80)
    assert mobile_library.membership(database, value) == (1, None, True)
    assert mobile_library.membership(database, mobile_library.Library(**query)) == (
        1,
        "M" * 96,
        False,
    )
    assert b"XYZ" * 80 not in database.read_bytes()
    newer = value.model_copy(update={"base": 1, "mapping": "N" * 96})
    assert mobile_library.membership(database, newer) == (2, None, True)
    assert mobile_library.membership(database, value) == (2, "N" * 96, False)
    assert mobile_library.membership(
        database, mobile_library.Library(key="c" * 64, mapped=True)
    ) == (0, None, False)
