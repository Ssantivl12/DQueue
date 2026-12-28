import hashlib
import hmac
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from dqueue import mobile_auth
from dqueue.mobile import create_app
from dqueue.mobile_research import operate

URL = "/api/mobile/research"
KEY = "d" * 64
GAP = {"key": KEY, "coded": True, "missing": 15}


@pytest.fixture
def service(tmp_path, monkeypatch):
    pepper = tmp_path / "salt"
    pepper.write_bytes(b"X" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_CLIENT_ID", "a" * 32)
    monkeypatch.setenv("DQUEUE_MOBILE_PEPPER_FILE", str(pepper))
    monkeypatch.setattr(
        mobile_auth,
        "_post",
        lambda data: httpx.Response(
            200, json={"access_token": data["refresh_token"], "expires_in": 3600}
        ),
    )
    monkeypatch.setattr(
        mobile_auth, "_profile", lambda user: httpx.Response(200, json={"account_id": user})
    )
    client = TestClient(create_app(tmp_path / "mobile.sqlite3"))

    def login(user):
        data = client.post("/api/mobile/session", json={"refresh_token": user}).json()
        return data["owner"][:12], {"Authorization": "Bearer " + data["sync_token"]}

    return client, login


def test_private_genre_context_is_versioned_isolated_and_retractable(service, tmp_path):
    client, login = service
    _, first = login("first")
    _, second = login("second")
    owner = hmac.digest(b"X" * 32, b"first", "sha256").hex()
    path = tmp_path / f"spotify-{owner}.genres.json"
    items = {KEY: {"genres": ["jazz"], "weight": 0.6}}
    path.write_text(json.dumps(items))
    body = {"after": 0, "pool": "recordings-v1", "gaps": []}

    def sync(headers, **extra):
        response = client.post(URL, headers=headers, json={**body, **extra})
        assert response.status_code == 200
        return response.json()

    assert "context" not in sync(first)
    assert "context" not in sync(second, context="")
    result = sync(first, context="")
    assert result["changes"] == [] and result["context"]["items"] == items
    version = result["context"]["version"]
    assert "context" not in sync(first, context=version)
    path.write_text(json.dumps({KEY: {"genres": ["jazz"], "weight": 2}}))
    assert "context" not in sync(first, context="")
    path.unlink()
    assert sync(first, context=version)["context"] == {"version": "", "items": {}}
    assert not (tmp_path / "recordings-v1.sqlite3").exists()


def test_exchange(service, tmp_path):
    client, login = service
    a, alice = login("alice")
    b, bob = login("bob")

    def sync(headers, after=0, gaps=None):
        response = client.post(URL, headers=headers, json={"after": after, "gaps": gaps or []})
        assert response.status_code == 200
        return response.json()

    for headers in (alice, bob, alice):
        assert sync(headers, gaps=[GAP]) == {"accepted": 1, "changes": [], "more": False}

    def pending(profile):
        return operate(tmp_path, profile, "pending", {})["items"]

    assert len(pending(a)) == len(pending(b)) == 1

    def save(previous, method, **values):
        return operate(
            tmp_path,
            a,
            "save",
            {
                "ref": KEY[:12],
                "method": method,
                "values": values,
                "previous": previous,
                "source": "Independent fixture",
            },
        )

    assert not save(0, "hypothesis", tags=["happy"])["published"]
    assert not sync(alice)["changes"]
    with pytest.raises(ValueError):
        save(0, "personal", tags=["happy"])
    assert save(1, "measured", tempo=110, ab_loudness=0, onset_rate=2)["revision"] == 2
    assert pending(a)[0]["missing"] == ["tags"]
    save(2, "personal", tags=["relaxed"])
    delta = sync(alice, after=2, gaps=[GAP])["changes"]
    assert delta == [
        {
            "key": KEY,
            "revision": 3,
            "values": {"tempo": 110, "ab_loudness": 0, "onset_rate": 2, "tags": ["relaxed"]},
        }
    ]
    assert sync(alice)["changes"] == delta
    assert not pending(a) and pending(b) and not sync(bob)["changes"]
    assert not sync(alice, after=3)["changes"]
    save(3, "retract", tempo=None)
    assert pending(a)[0]["missing"] == ["tempo"]
    assert "tempo" not in sync(alice, after=3)["changes"][0]["values"]
    assert len(operate(tmp_path, a, "history", {"ref": KEY[:12]})) == 4
    assert not operate(tmp_path, b, "history", {"ref": KEY[:12]})
    for values in (
        {"tempo": 600},
        {"tempo": -1},
        {"ab_loudness": 2},
        {"tags": ["<invalid>"]},
        {"tags": ["sad", "sad"]},
        {"extra": "x"},
    ):
        with pytest.raises(ValueError):
            save(4, "measured", **values)
    with pytest.raises(ValueError):
        save(4, "hypothesis", tempo=100)


def test_no_public_writes_or_metadata(service):
    client, login = service
    profile, headers = login("a")
    data = {"after": 0, "gaps": [GAP]}
    assert client.post(URL, json=data).status_code == 401
    for bad in (
        {"owner": profile},
        {"values": {"tempo": 80}},
        {"after": -1},
        {"gaps": [GAP] * 1001},
        {"gaps": [{**GAP, "title": "leak"}]},
        {"gaps": [{**GAP, "key": "spotify:track:1"}]},
    ):
        assert client.post(URL, headers=headers, json={**data, **bad}).status_code == 422
    assert client.post("/api/mobile/logout", headers=headers).status_code == 204
    assert client.post(URL, headers=headers, json=data).status_code == 401


def test_proposals_are_private_to_review_and_cannot_publish(service, tmp_path):
    client, login = service
    profile, alice = login("alice")
    _, bob = login("bob")
    code = "USUAN2100030"
    key = hashlib.sha256(f"recordings-v1|{code}".encode()).hexdigest()
    proposal = {"isrc": code, "duration_ms": 203400}
    gap = {**GAP, "key": key, "proposal": proposal}
    payload = {"after": 0, "pool": "recordings-v1", "gaps": [gap]}
    for mistake in (
        {"key": KEY},
        {"coded": False},
        {"proposal": {**proposal, "duration_ms": 0}},
        {"proposal": {**proposal, "owner": profile}},
        {"proposal": {**proposal, "title": "leak"}},
    ):
        assert (
            client.post(
                URL, headers=alice, json={**payload, "gaps": [{**gap, **mistake}]}
            ).status_code
            == 422
        )
    assert client.post(URL, headers=alice, json={**payload, "pool": None}).status_code == 422
    for headers in [alice, bob, alice]:
        assert client.post(URL, headers=headers, json=payload).json() == {
            "accepted": 1,
            "changes": [],
            "more": False,
        }
    with pytest.raises(ValueError):
        operate(tmp_path, profile, "proposals", {})

    def proposals():
        return operate(tmp_path, "shared", "proposals", {})

    assert proposals() == [{**proposal, "ref": key[:12], "status": "pending", "source": None}]
    assert code not in str(operate(tmp_path, "shared", "pending", {}))
    decision = {
        "ref": key[:12],
        "duration_ms": 203400,
        "decision": "accepted",
        "source": "https://example.org/evidence",
    }
    assert operate(tmp_path, "shared", "decide", decision) == {
        "status": "accepted",
        "published": False,
    }
    with pytest.raises(ValueError):
        operate(tmp_path, "shared", "decide", decision)
    other = {**gap, "proposal": {**proposal, "duration_ms": 204000}}
    assert (
        client.post(URL, headers=bob, json={**payload, "gaps": [gap, other]}).json()["changes"]
        == []
    )
    assert [r["status"] for r in proposals()] == ["accepted", "pending"]
    assert operate(tmp_path, "shared", "history", {"ref": key[:12]}) == []
    assert not list(tmp_path.glob("spotify-*.sqlite3"))


def test_proposal_batches_are_deduplicated_and_never_broadcast(service, tmp_path):
    client, login = service
    _, alice = login("alice")
    _, bob = login("bob")
    codes = [f"ZZDQ1{i:07d}" for i in range(1001)]
    for start in range(0, len(codes), 200):
        gaps = [
            {
                **GAP,
                "key": hashlib.sha256(f"recordings-v1|{code}".encode()).hexdigest(),
                "proposal": {"isrc": code, "duration_ms": 213000},
            }
            for code in codes[start : start + 200]
        ]
        payload = {"pool": "recordings-v1", "after": 0, "emotion": True, "gaps": gaps}
        for account in [alice, alice, bob]:
            assert client.post(URL, headers=account, json=payload).json() == {
                "accepted": len(gaps),
                "changes": [],
                "more": False,
            }
    entries = operate(tmp_path, "shared", "proposals", {})
    assert len(entries) == len(codes)
    assert {row["isrc"] for row in entries if row["status"] == "pending"} == set(codes)


def test_common_pool_no_profile_required(service, tmp_path):
    client, login = service
    a, alice = login("alice")
    _, bob = login("bob")

    def sync(headers, gaps=None, after=0):
        payload = {"pool": "recordings-v1", "gaps": gaps or [], "after": after}
        response = client.post(URL, headers=headers, json=payload)
        assert response.status_code == 200
        return response.json()

    def pending():
        return operate(tmp_path, "shared", "pending", {})["items"]

    assert not sync(alice, [GAP, GAP])["changes"]
    assert not sync(bob, [{**GAP, "missing": 1}])["changes"]
    assert len(pending()) == 1 and len(pending()[0]["missing"]) == 4
    assert not list(tmp_path.glob("spotify-*.sqlite3"))
    entry = {
        "ref": KEY[:12],
        "method": "personal",
        "values": {"tags": ["nostalgia"]},
        "previous": 0,
        "source": "private evidence",
    }
    with pytest.raises(ValueError):
        operate(tmp_path, "shared", "save", entry)
    operate(tmp_path, "shared", "save", {**entry, "method": "hypothesis"})
    assert not sync(bob)["changes"]
    publication = {**entry, "previous": 1, "method": "curated"}
    result = operate(tmp_path, "shared", "save", publication)
    assert operate(tmp_path, "shared", "save", publication) == result
    assert operate(tmp_path, "shared", "save", {**publication, "previous": 2}) == result
    assert operate(tmp_path, "shared", "save", {**publication, "previous": 2, "source": "another"})[
        "unchanged"
    ]
    assert len(operate(tmp_path, "shared", "history", {"ref": KEY[:12]})) == 2
    assert result["revision"] == 2
    shared = sync(alice)
    assert sync(bob) == shared
    assert shared["changes"] == [{"key": KEY, "revision": 2, "values": {"tags": ["nostalgia"]}}]
    assert not sync(bob, [GAP], 2)["changes"]
    assert len(pending()) == 1 and "tags" not in pending()[0]["missing"]
    private = client.post(URL, headers=alice, json={"after": 0, "gaps": [GAP]})
    assert not private.json()["changes"]
    operate(tmp_path, a, "save", entry)
    assert sync(alice) == sync(bob) == shared
    full = {
        **entry,
        "previous": 2,
        "method": "measured",
        "values": {"tempo": 90, "ab_loudness": 0, "onset_rate": 3},
    }
    operate(tmp_path, "shared", "save", full)
    sync(alice, [GAP])
    assert not pending()
    assert (
        client.post(URL, json={"pool": "recordings-v1", "after": 0, "gaps": []}).status_code == 401
    )


def test_feelings_are_private_idempotent_and_reversible(service, tmp_path):
    client, login = service
    _, alice = login("alice")
    _, bob = login("bob")
    vote = {"id": "1" * 32, "key": KEY, "valence": 0, "arousal": 4, "tags": ["sad", "nostalgia"]}
    url = "/api/mobile/feelings"

    def send(headers, observations, after=0):
        return client.post(
            url, headers=headers, json={"observations": observations, "after": after}
        )

    assert send({}, [vote]).status_code == 401
    assert client.get("/api/mobile/changes").status_code == 401
    assert client.post("/internal/catalog-published").status_code == 404
    for bad in (
        {"owner": "alice"},
        {"valence": 5},
        {"arousal": -1},
        {"tags": ["sad", "sad"]},
        {"reset": True},
    ):
        assert send(alice, [{**vote, **bad}]).status_code == 422
    first = send(alice, [vote]).json()
    assert first == send(alice, [vote]).json()
    assert first["changes"] == [
        {
            "version": 1,
            "key": KEY,
            "stats": {"n": 1, "valence": 0, "arousal": 4, "tags": {"sad": 1, "nostalgia": 1}},
        }
    ]
    assert not send(bob, []).json()["changes"]
    assert send(alice, [{**vote, "valence": 4}]).status_code == 409
    assert send(bob, [{**vote, "valence": 4}]).json()["changes"][0]["stats"]["valence"] == 4
    other = {**vote, "id": "2" * 32, "valence": 4}
    assert send(alice, [other], 1).json()["changes"][0]["stats"]["n"] == 2
    clear = {"id": "3" * 32, "key": KEY, "reset": True}
    assert send(alice, [clear], 2).json()["changes"][0]["stats"] is None
    assert not send(alice, [other], 3).json()["changes"]
    assert send(bob, []).json()["changes"][0]["stats"]["n"] == 1
    assert not (tmp_path / "recordings-v1.sqlite3").exists()
    client.post("/api/mobile/logout", headers=alice)
    assert send(alice, []).status_code == 401


def test_emotional_dimensions_are_opt_in_and_versioned(service, tmp_path):
    client, login = service
    _, user = login("test")
    body = {"pool": "recordings-v1", "after": 0, "gaps": [GAP]}
    client.post(URL, headers=user, json=body)
    entry = {"ref": KEY[:12], "method": "curated", "source": "independent fixture", "previous": 0}
    for values in ({"valence": -0.1}, {"arousal": 1.1}, {"scores": {"sad": 2}}):
        with pytest.raises(ValueError):
            operate(tmp_path, "shared", "save", {**entry, "values": values})
    values = {"valence": 0.2, "arousal": 0.8, "tags": ["sad"], "scores": {"sad": 0.95}}
    operate(tmp_path, "shared", "save", {**entry, "values": values})
    assert client.post(URL, headers=user, json=body).json()["changes"][0]["values"] == {
        "tags": ["sad"]
    }
    body["emotion"] = True
    assert client.post(URL, headers=user, json=body).json()["changes"][0]["values"] == values


def test_notifications_do_not_disclose_other_accounts():
    import asyncio
    from pathlib import Path

    from dqueue.mobile_feedback import Signals

    async def check():
        hub = Signals()
        streams = [hub.stream(Path(name), lambda: True) for name in ("a", "b")]
        for stream in streams:
            assert await anext(stream) == "data: ready\n\n"
        hub.notify(Path("a"))
        assert [e.is_set() for e in hub.listeners] == [True, False]
        assert await anext(streams[0]) == "data: refresh\n\n"
        hub.notify()
        for stream in streams:
            assert await anext(stream) == "data: refresh\n\n"
            await stream.aclose()
        assert not hub.listeners

    asyncio.run(check())


def test_live_sse_with_real_http(service):
    import socket
    import threading
    import time

    import uvicorn

    client, login = service
    _, headers = login("sse")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(
            uvicorn.Config(client.app, log_level="error", proxy_headers=False, ws="none")
        )
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.05)
            with (
                httpx.Client(base_url=origin, trust_env=False, timeout=5) as api,
                api.stream("GET", "/api/mobile/changes", headers=headers) as stream,
            ):
                assert stream.status_code == 200
                lines = stream.iter_lines()
                assert next(lines) == "data: ready" and next(lines) == ""
                assert api.post("/internal/catalog-published").status_code == 204
                assert next(lines) == "data: refresh" and next(lines) == ""
                vote = {"id": "2" * 32, "key": KEY, "valence": 2, "arousal": 3}
                reply = api.post(
                    "/api/mobile/feelings",
                    headers=headers,
                    json={"after": 0, "observations": [vote]},
                )
                assert reply.status_code == 200 and next(lines) == "data: refresh"
        finally:
            server.should_exit = True
            thread.join(timeout=6)
            assert not thread.is_alive()


def test_private_library_totals(service, tmp_path):
    import sqlite3
    from contextlib import closing

    client, login = service
    first, a = login("A")
    second, b = login("B")

    def send(headers, **extra):
        counts = {
            "total": 9,
            "labels": 1,
            "acoustic": 8,
            "full": 7,
            "duplicates": 5,
            "skipped": 1,
            "measured": 51,
            "lists": 3,
            "read": 3,
            "complete": True,
        }
        return client.post(
            "/api/mobile/feelings",
            headers=headers,
            json={"after": 0, "observations": [], "coverage": {**counts, **extra}},
        )

    for invalid in ({"read": 1}, {"total": 7}, {"title": "private"}, {"owner": first}):
        assert send(a, **invalid).status_code == 422
    assert send(a).json() == {"accepted": [], "changes": [], "more": False}
    assert send(a, measured=43, total=77).status_code == 200
    assert send(a, measured=60, complete=False, read=1).status_code == 200
    assert send(b, total=800).status_code == 200
    for name, expected, count in [(first, 9, 2), (second, 800, 1)]:
        with closing(sqlite3.connect(next(tmp_path.glob(f"spotify-{name}*.sqlite3")))) as db:
            assert db.execute("SELECT COUNT(*) FROM coverage").fetchone()[0] == count
            assert (
                json.loads(
                    db.execute("SELECT summary FROM coverage WHERE complete=1").fetchone()[0]
                )["total"]
                == expected
            )
    assert not (tmp_path / "recordings-v1.sqlite3").exists()
