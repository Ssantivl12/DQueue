import wave
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient
from mutagen.id3 import TCON, TIT2, TPE1, TSRC, UFID
from mutagen.wave import WAVE

from dqueue import spotify
from dqueue.main import create_app

LOOPBACK = "http://127.0.0.1:8000"


def test_saved_tracks_use_explicit_scope_and_preserve_paged_order(tmp_path, monkeypatch):
    track = {
        "type": "track",
        "name": "Una canción",
        "uri": "spotify:track:" + "1" * 22,
        "artists": [{"name": "Una artista"}],
    }
    offsets = []

    def respond(request):
        if request.url.host == "accounts.spotify.com":
            return httpx.Response(
                200, json={"access_token": "test", "refresh_token": "test", "expires_in": 3600}
            )
        assert request.method == "GET" and request.url.path == "/v1/me/tracks"
        assert request.headers["Authorization"] == "Bearer test"
        assert request.url.params["limit"] == "50"
        offset = request.url.params["offset"]
        offsets.append(offset)
        if offset == "0":
            return httpx.Response(
                200,
                json={
                    "next": "https://api.spotify.com/v1/me/tracks?limit=50&offset=2",
                    "items": [{"track": track}, {"track": None}],
                },
            )
        return httpx.Response(
            200,
            json={
                "next": None,
                "items": [
                    {"track": track},
                    {"track": track | {"uri": "spotify:track:" + "2" * 22}},
                    {"track": track | {"is_local": True}},
                    {"track": track | {"is_playable": False}},
                ],
            },
        )

    monkeypatch.setenv("DQUEUE_SPOTIFY_CLIENT_ID", "test")
    monkeypatch.setattr(
        spotify,
        "httpx",
        SimpleNamespace(
            Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(respond), **kw)
        ),
    )
    client = TestClient(create_app(tmp_path / "test.sqlite3"), base_url=LOOPBACK)
    assert client.get("/api/spotify/saved").status_code == 401
    location = client.get("/api/spotify/connect", follow_redirects=False).headers["location"]
    params = parse_qs(urlsplit(location).query)
    assert "user-library-read" in params["scope"][0].split()
    callback = client.get(
        "/api/spotify/callback",
        params={"state": params["state"][0], "code": "test"},
        follow_redirects=False,
    )
    assert callback.status_code == 303
    result = client.get("/api/spotify/saved")
    assert result.status_code == 200, result.text
    playlist = result.json()
    assert offsets == ["0", "2"]
    assert playlist["unavailable"] == 3
    assert [item["spotify_uri"][-1] for item in playlist["tracks"]] == ["1", "1", "2"]
    assert all(item["recording_id"] is None for item in playlist["tracks"])


def _make_wave(path, *, title, isrc, mbid=None):
    with wave.open(str(path), "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(8000)
        stream.writeframes(b"\x00\x00" * 8000)
    audio = WAVE(path)
    audio.add_tags()
    for frame in (
        TIT2(encoding=3, text=[title]),
        TPE1(encoding=3, text=["Una artista"]),
        TCON(encoding=3, text=["Reggaetón", "Pop latino"]),
        TSRC(encoding=3, text=[isrc]),
    ):
        audio.tags.add(frame)
    if mbid:
        audio.tags.add(UFID(owner="http://musicbrainz.org", data=mbid.encode()))
    audio.save()


def test_local_folder_metadata_playback_partial_requests_and_session(tmp_path, monkeypatch):
    folder = tmp_path / "private-music"
    folder.mkdir()
    subfolder = folder / "subfolder"
    subfolder.mkdir()
    first = folder / "a.wav"
    second = subfolder / "b.wav"
    mbid = "1bf6bf70-0b0d-4f7d-96e8-00a869280202"
    _make_wave(first, title="Voz", isrc="US-AAA-26-00001", mbid=mbid)
    _make_wave(second, title="Voz en vivo", isrc="US-AAA-26-00002")
    (folder / "broken.wav").write_bytes(b"invalid")
    (folder / "notes.txt").write_bytes(b"private")
    outside = tmp_path / "a.wav"
    _make_wave(outside, title="Fuera de la carpeta", isrc="US-AAA-26-00003")
    original = first.read_bytes()
    monkeypatch.setenv("DQUEUE_MUSIC_DIR", str(folder))
    app = create_app(tmp_path / "test.sqlite3")
    client = TestClient(app, base_url=LOOPBACK, client=("127.0.0.1", 5000))
    response = client.get("/api/local")
    assert response.status_code == 200, response.text
    playlist = response.json()
    assert playlist["unavailable"] == 1
    assert [track["title"] for track in playlist["tracks"]] == ["Voz", "Voz en vivo"]
    track, other = playlist["tracks"]
    assert track["recording_id"] == mbid and other["recording_id"] == "USAAA2600002"
    assert track["artist"] == "Una artista"
    assert track["styles"] == ["Reggaetón", "Pop latino"]
    assert track["seconds"] == 1 and track["spotify_uri"] is None
    assert str(folder) not in response.text
    media_path = track["audio_url"]
    restarted = TestClient(
        create_app(tmp_path / "test.sqlite3"), base_url=LOOPBACK, client=("127.0.0.1", 5000)
    )
    media = restarted.get(media_path, headers={"Range": "bytes=0-3"})
    assert media.status_code == 206 and media.content == b"RIFF"
    assert media.headers["content-type"] == "audio/wav"
    assert restarted.get("/api/local/media/" + "a" * 64).status_code == 404
    assert restarted.get("/api/local/media/" + "notes.txt").status_code == 404
    assert first.read_bytes() == original
    session = client.post("/api/sessions", json=playlist)
    assert session.status_code == 201, session.text
    assert session.json()["tracks"][0]["audio_url"] == media_path

    remote = TestClient(app, base_url=LOOPBACK, client=("192.0.2.4", 5000))
    assert remote.get("/api/local").status_code == 403
    assert remote.get(media_path).status_code == 403
    _make_wave(first, title="Grabación distinta", isrc="US-AAA-26-00004")
    assert client.get(media_path).status_code == 404
    refreshed = client.get("/api/local").json()["tracks"][0]["audio_url"]
    assert refreshed != media_path and client.get(refreshed).status_code == 200


def test_local_folder_requires_an_explicit_configuration(tmp_path, monkeypatch):
    monkeypatch.delenv("DQUEUE_MUSIC_DIR", raising=False)
    client = TestClient(
        create_app(tmp_path / "test.sqlite3"), base_url=LOOPBACK, client=("127.0.0.1", 5000)
    )
    assert client.get("/api/local").status_code == 503
