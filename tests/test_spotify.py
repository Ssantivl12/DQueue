import httpx
from fastapi.testclient import TestClient

from dqueue.main import create_app
from dqueue.sequence import Track
from dqueue.spotify import _import_track, _items


def test_playlist_pagination_preserves_repeated_items():
    offsets = []

    def response(request):
        offset = request.url.params["offset"]
        offsets.append(offset)
        return httpx.Response(
            200,
            json={"items": [{"track": {"id": "same"}}], "next": "next" if offset == "0" else None},
        )

    with httpx.Client(transport=httpx.MockTransport(response)) as client:
        result = list(_items(client, "playlists/test/items", 100))
    assert offsets == ["0", "50"]
    assert [entry["track"]["id"] for entry in result] == ["same", "same"]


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
    from types import SimpleNamespace
    from urllib.parse import parse_qs, urlsplit

    from dqueue import spotify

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
