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
    # Legacy and shared requests can never read each other's revisions.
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
