from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from dqueue import spotify
from dqueue.main import create_app
from dqueue.sequence import Track
from dqueue.spotify import _import_track, _items


def test_playlist_pagination_crosses_the_previous_local_playlist_cap():
    offsets = []

    def response(request):
        assert request.url.params["limit"] == "50"
        offset = int(request.url.params["offset"])
        offsets.append(offset)
        end = min(offset + 50, 1001)
        return httpx.Response(
            200,
            json={
                "items": [{"id": str(i)} for i in range(offset, end)],
                "next": f"https://api.spotify.com/v1/me/playlists?offset={end}" if end < 1001 else None,
            },
        )

    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        result = list(_items(client, "me/playlists"))
    assert offsets == list(range(0, 1001, 50))
    assert [entry["id"] for entry in result] == [str(i) for i in range(1001)]


def test_playlist_pagination_rejects_a_cursor_that_repeats_the_page():
    calls = []

    def response(request):
        calls.append(request.url)
        return httpx.Response(
            200, json={"items": [None], "next": "https://api.spotify.com/v1/me/tracks?offset=0"}
        )

    with (
        httpx.Client(transport=httpx.MockTransport(response)) as client,
        pytest.raises(HTTPException) as exc,
    ):
        list(_items(client, "me/tracks"))
    assert exc.value.status_code == 502
    assert len(calls) == 1


def _connected_loopback(monkeypatch, respond):
    def upstream(request):
        if request.url.host == "accounts.spotify.com":
            return httpx.Response(
                200, json={"access_token": "test", "refresh_token": "test", "expires_in": 3600}
            )
        assert request.url.host == "api.spotify.com"
        assert request.headers["authorization"] == "Bearer test"
        return respond(request)

    monkeypatch.setenv("DQUEUE_SPOTIFY_CLIENT_ID", "test")
    mock = SimpleNamespace(
        Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(upstream), **kw)
    )
    monkeypatch.setattr(spotify, "httpx", mock)
    app = FastAPI()
    app.include_router(spotify.spotify_router())
    client = TestClient(app, base_url="http://127.0.0.1:8000")
    location = client.get("/api/spotify/connect", follow_redirects=False).headers["location"]
    state = parse_qs(urlsplit(location).query)["state"][0]
    callback = client.get(
        "/api/spotify/callback", params={"state": state, "code": "test"}, follow_redirects=False
    )
    assert callback.status_code == 303
    return client


@pytest.mark.parametrize(
    ("embedded", "track_count", "offsets"),
    [(True, 50, []), (True, 151, [50, 150]), (False, 151, [0, 100])],
)
def test_playlist_import_reuses_the_first_page_when_available(
    monkeypatch, embedded, track_count, offsets
):
    playlist_id = "p" * 22
    path = "/v1/playlists/" + playlist_id
    entries = [
        {"item": {"type": "track", "uri": "spotify:track:" + f"{i % 2:022d}"}}
        for i in range(track_count)
    ]
    entries[2] = None
    calls = []

    def page(offset, limit):
        end = offset + limit
        return {
            "items": entries[offset:end],
            "offset": offset,
            "next": f"https://api.spotify.com{path}/items?offset={end}" if end < track_count else None,
        }

    def response(request):
        calls.append((request.url.path, request.url.params.get("offset")))
        if request.url.path == path:
            assert "items" in request.url.params["fields"]
            details = {"name": "Viaje"}
            if embedded:
                details["items"] = page(0, 50)
            return httpx.Response(200, json=details)
        assert request.url.path == path + "/items"
        assert request.url.params["limit"] == "100"
        return httpx.Response(200, json=page(int(request.url.params["offset"]), 100))

    client = _connected_loopback(monkeypatch, response)
    result = client.get(f"/api/spotify/playlists/{playlist_id}")
    assert result.status_code == 200, result.text
    playlist = result.json()
    assert playlist["title"] == "Viaje"
    assert playlist["unavailable"] == 1
    assert [track["spotify_uri"] for track in playlist["tracks"]] == [
        entry["item"]["uri"] for entry in entries if entry
    ]
    assert calls == [(path, None), *((path + "/items", str(offset)) for offset in offsets)]


@pytest.mark.parametrize("quota", [False, True])
def test_spotify_rate_limit_is_reported_without_automatic_retries(monkeypatch, quota):
    calls = []

    def response(request):
        calls.append(request.url.path)
        reason = {"reason": "QUOTA_EXCEEDED"} if quota else {}
        return httpx.Response(429, headers={"Retry-After": "75"}, json={"error": reason})

    client = _connected_loopback(monkeypatch, response)
    result = client.get("/api/spotify/saved")
    assert result.status_code == 429
    assert result.headers["Retry-After"] == "75"
    assert ("cuota" in result.json()["detail"]) == quota
    assert calls == ["/v1/me/tracks"]


def test_spotify_entries_only_receive_features_from_exact_independent_identity():
    source = Track(
        title="Independent",
        artist="Artist",
        recording_id="USUAN2100030",
        tags=["relaxed"],
        tempo=89,
    )
    entry = {
        "item": {
            "type": "track",
            "name": "Recording",
            "artists": [{"name": "Artist"}],
            "uri": "spotify:track:1234567890123456789012",
            "external_ids": {"isrc": "USUAN2100030"},
            "tempo": 1234,
        }
    }
    match = _import_track(entry, {source.recording_id: source})
    assert match.tempo == 89 and match.tags == ["relaxed"]
    unmatched = _import_track(entry, {})
    assert unmatched.tempo is None and unmatched.tags == [] and unmatched.spotify_uri
    entry["item"]["is_playable"] = False
    assert _import_track(entry, {}) is None


def test_oauth_start_requires_loopback_and_rejects_mismatched_callback(tmp_path, monkeypatch):
    monkeypatch.setenv("DQUEUE_SPOTIFY_CLIENT_ID", "public-test-client")
    client = TestClient(create_app(tmp_path / "state.sqlite3"), base_url="http://127.0.0.1:8000")
    response = client.get("/api/spotify/connect", follow_redirects=False)
    assert (
        response.status_code == 303 and "code_challenge_method=S256" in response.headers["location"]
    )
    assert "HttpOnly" in response.headers["set-cookie"]
    assert client.get("/api/spotify/callback?state=wrong&code=demo").status_code == 400
    assert client.get("/api/spotify/connect", headers={"Host": "example.test"}).status_code == 403


def test_player_controls_use_only_the_authorized_device_api(tmp_path, monkeypatch):
    calls = []

    def respond(req):
        if req.url.host == "accounts.spotify.com":
            return httpx.Response(
                200, json={"access_token": "test", "refresh_token": "test", "expires_in": 3600}
            )
        assert req.headers["authorization"] == "Bearer test"
        calls.append((req.method, req.url.path, dict(req.url.params)))
        return httpx.Response(204)

    monkeypatch.setenv("DQUEUE_SPOTIFY_CLIENT_ID", "test")
    client = TestClient(create_app(tmp_path / "test.sqlite3"), base_url="http://127.0.0.1:8000")
    mock = SimpleNamespace(
        Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(respond), **kw)
    )
    monkeypatch.setattr(spotify, "httpx", mock)
    url = "/api/spotify/control"
    assert client.post(url, json={"action": "next"}).status_code == 401
    location = client.get("/api/spotify/connect", follow_redirects=False).headers["location"]
    state = parse_qs(urlsplit(location).query)["state"][0]
    result = client.get(
        "/api/spotify/callback", params={"state": state, "code": "test"}, follow_redirects=False
    )
    assert result.status_code == 303
    uri = "spotify:track:" + "a" * 22
    for action in ("previous", "pause", "resume", "next", "queue"):
        payload = {"action": action}
        if action == "queue":
            payload["uri"] = uri
        assert client.post(url, json=payload).json() == {"sent": True}
    for invalid in (
        {"action": "queue"},
        {"action": "next", "uri": uri},
        {"action": "anything"},
        {"action": "queue", "uri": "bad"},
    ):
        assert client.post(url, json=invalid).status_code == 422
    assert calls == [
        ("POST", "/v1/me/player/previous", {}),
        ("PUT", "/v1/me/player/pause", {}),
        ("PUT", "/v1/me/player/play", {}),
        ("POST", "/v1/me/player/next", {}),
        ("POST", "/v1/me/player/queue", {"uri": uri}),
    ]
