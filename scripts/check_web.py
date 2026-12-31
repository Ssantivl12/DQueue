"""Run the exported Spotify UI and real loopback API with an isolated Spotify transport."""

import hashlib
import json
import os
import socket
import tempfile
import time
from pathlib import Path
from threading import Thread
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
import uvicorn
from fastapi.testclient import TestClient
from playwright.sync_api import expect, sync_playwright

from dqueue import mobile, mobile_auth, spotify
from dqueue.web import create_app

PLAYLIST = "p" * 22
CALLS = []
SDK_URL = "https://sdk.scdn.co/spotify-player.js"
SCOPES = {"streaming", "user-read-email", "user-read-private", "user-modify-playback-state"}
SDK = """
window.Spotify = {Player: class {
    constructor(options) {
        if (options.name !== 'DQueue Web') throw Error('Unexpected device');
        window.tabPlayer=this;
        this.options=options;
        this.listeners={};
        this.activations=0;
    }
    addListener(name,listener) {this.listeners[name]=listener;}
    async connect() {
        this.options.getOAuthToken(value=>{
            if (value!=='test') throw Error('Wrong SDK token');
            this.listeners.ready({device_id:'browser-device'});
        });
        return true;
    }
    disconnect() {this.closed=true;}
    async activateElement() {this.activations++;}
    async getCurrentState() {return this.state;}
    async setVolume(level) {this.volume=level;}
    async getVolume() {return this.volume ?? .75;}
    async seek(ms) {
        this.seekTo=ms;
        this.emit(this.state.track_window.current_track.uri,this.state.paused,ms);
    }
    emit(uri,paused=false,position=25000,previous_tracks=[]) {
        this.state={paused,position,duration:180000,track_window:{current_track:{uri},previous_tracks}};
        this.listeners.player_state_changed(this.state);
    }
    async pause() {this.emit(this.state.track_window.current_track.uri,true,this.state.position);}
    async resume() {this.emit(this.state.track_window.current_track.uri,false,this.state.position);}
    async nextTrack() {
        this.skippedTo=this.state.track_window.next_tracks[0].uri;
        this.emit(this.skippedTo,false,0);
    }
    finish(rewind) {
        const uri=this.state.track_window.current_track.uri;
        this.emit(uri,true,rewind ? 0 : 180000,rewind ? [{uri}] : []);
        this.listeners.player_state_changed(this.state);
    }
}};
window.onSpotifyWebPlaybackSDKReady();
"""


def uri(n):
    return "spotify:track:" + str(n) * 22


def respond(request):
    if request.url.host == "accounts.spotify.com":
        return httpx.Response(
            200, json={"access_token": "test", "refresh_token": "test", "expires_in": 3600}
        )
    assert request.headers["Authorization"] == "Bearer test"
    path = request.url.path
    if path.startswith("/v1/me/player/"):
        assert request.url.params["device_id"] == "browser-device"
        if path == "/v1/me/player/queue":
            assert request.method == "POST"
            CALLS.append(("queue", request.url.params["uri"]))
            return httpx.Response(204)
        assert request.method == "PUT" and path == "/v1/me/player/play"
        CALLS.append((path.split("/")[-1], json.loads(request.content or "{}")))
        return httpx.Response(204)
    if path == "/v1/me/playlists":
        rows = [{"name": "Viaje", "id": PLAYLIST}]
    elif path == "/v1/playlists/" + PLAYLIST:
        return httpx.Response(200, json={"name": "Viaje"})
    else:
        assert path in ("/v1/me/tracks", f"/v1/playlists/{PLAYLIST}/items")
        rows = [
            {
                "track": {
                    "name": name,
                    "uri": uri(i),
                    "type": "track",
                    "artists": [{"name": "Artista"}],
                    "duration_ms": 180000,
                }
            }
            for i, name in enumerate(["Inicio", "Segunda", "Tercera"], 1)
        ]
        rows.append({"is_local": True, "track": dict(rows[0]["track"], name="Privada")})
    return httpx.Response(200, json={"items": rows, "next": None})


def check(browser, base: str, width: int) -> None:
    page = browser.new_page(viewport={"width": width, "height": 800})
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: requests.append(urlsplit(req.url).path))
    page.set_default_timeout(10000)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    def authorize(route):
        response = route.fetch(max_redirects=0)
        query = parse_qs(urlsplit(response.headers["location"]).query)
        assert query["redirect_uri"] == [base + "/api/spotify/callback"]
        assert query["code_challenge_method"] == ["S256"]
        assert SCOPES.issubset(query["scope"][0].split())
        route.fulfill(
            response=response,
            headers={
                **response.headers,
                "location": query["redirect_uri"][0] + "?code=test&state=" + query["state"][0],
            },
        )

    page.route("**/api/spotify/connect", authorize)
    CALLS.clear()
    page.route(SDK_URL, lambda r: r.fulfill(content_type="application/javascript", body=SDK))
    page.add_init_script("localStorage.setItem('dqueue-session','previous')")
    page.goto(base)
    expect(button("Conectar Spotify")).to_be_visible()
    page.goto(base + "/api/spotify/callback?error=access_denied")
    expect(page.get_by_role("alert")).to_contain_text("No se completó el acceso")
    assert page.url == base + "/"
    for path in ("/api/demo", "/api/local", "/api/sessions/previous", "/media/demo.mp3"):
        assert page.request.get(base + path).status == 404
    button("Conectar Spotify").click()
    expect(button("Viaje")).to_be_visible()
    assert page.request.post(base + "/api/spotify/player-token").status == 403
    reply = page.request.post(base + "/api/spotify/player-token", headers={"Origin": base})
    assert reply.json() == {"access_token": "test"} and reply.headers["cache-control"] == "no-store"
    assert page.request.post(base + "/api/spotify/play", data={"uris": [uri(1)]}).status == 422
    page.get_by_label("Buscar una playlist").fill("via")
    expect(button("Mis me gusta")).to_have_count(0)
    button("Viaje").click()
    expect(button("Reproducir Inicio")).to_be_visible()
    expect(button("Reproducir Privada")).to_have_count(0)
    expect(page.locator('input[type="file"]')).to_have_count(0)
    page.get_by_label("Buscar pistas").fill("ter")
    expect(button("Reproducir Inicio")).to_have_count(0)
    page.get_by_label("Buscar pistas").fill("")
    expect(button("Enviar cola a Spotify")).to_have_count(0)
    expect(button("Aleatorio")).to_have_count(0)
    expect(button("Idioma")).to_be_enabled()
    expect(button("Encajó")).to_be_disabled()
    expect(button("No encajó")).to_be_disabled()
    expect(button("Valorar sesión")).to_be_in_viewport()
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / f"ready-{width}.png")
    button("Valorar sesión").click()
    expect(page.get_by_text("Elige una canción para valorar", exact=False)).to_be_visible()
    expect(button("Guardar valoración")).to_have_count(0)
    button("Cerrar").click()
    button("Dirección · Seguir").click()
    expect(button("Dirección · Calma")).to_be_enabled()
    assert not CALLS
    with page.expect_response(base + "/api/spotify/play"):
        button("Reproducir Inicio").click()
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
    expect(button("Pausar Spotify")).to_be_enabled()
    assert CALLS == [("play", {"uris": [uri(1)]})]
    assert page.evaluate("tabPlayer.activations > 0")
    timeline = page.get_by_role("slider", name="Posición de reproducción")
    expect(timeline).to_be_enabled()
    expect(timeline).to_have_attribute("max", "180000")
    page.wait_for_function("document.querySelector('input[type=range]').valueAsNumber > 25500")
    volume = page.get_by_role("slider", name="Volumen")
    expect(volume).to_have_value("75")
    volume.press("ArrowLeft")
    page.wait_for_function("tabPlayer.volume === 0.74")
    button("Silenciar").click()
    assert page.evaluate("tabPlayer.volume") == 0
    button("Activar sonido").click()
    assert page.evaluate("tabPlayer.volume") == 0.74
    button("Pausar Spotify").click()
    expect(button("Reanudar Spotify")).to_be_enabled()
    timeline.press("ArrowRight")
    expect(timeline).to_have_value("30000")
    timeline.click(position={"x": int(timeline.bounding_box()["width"]/2), "y": 10})
    page.wait_for_function("Math.abs(tabPlayer.seekTo - 90000) < 1500")
    assert page.evaluate("tabPlayer.state.paused")
    assert len(CALLS) == 1
    button("Dirección · Calma").click()
    button("Dirección · Energía").click()
    expect(button("Encajó")).to_be_in_viewport()
    button("Biblioteca").click()
    button("Encajó").click()
    expect(button("Encajó")).to_have_attribute("aria-pressed", "true")
    button("Volver a la playlist").click()
    expect(button("Encajó")).to_have_attribute("aria-pressed", "true")
    button("No encajó").click()
    expect(button("Encajó")).to_have_attribute("aria-pressed", "false")
    button("Valorar sesión").click()
    expect(button("No encajó · Inicio")).to_have_attribute("aria-pressed", "true")
    button("No encajó · Inicio").click()
    button("Cerrar").click()
    expect(button("No encajó")).to_have_attribute("aria-pressed", "false")
    assert len(CALLS) == 1 and page.evaluate("tabPlayer.state.paused")
    button("Repetir lista").click()
    button("Repetir canción").click()
    button("Desactivar repetición").click()
    button("Añadir Tercera a la cola").click()
    if width == 1280:
        button("Quitar prioridad a Tercera").click()
        expect(button("Añadir Tercera a la cola")).to_be_enabled()
        button("Añadir Tercera a la cola").click()
    if width < 1024:
        button("Ver cola").click()
        expect(page.get_by_text("Añadida por ti")).to_be_visible()
        button("Ver playlist").click()
    expect(button("Reanudar Spotify")).to_be_enabled()
    expect(page.get_by_text("Enviar cola", exact=False)).to_have_count(0)
    button("Reanudar Spotify").click()
    expect(button("Pausar Spotify")).to_be_enabled()
    icons = set()
    energy_box = button("Dirección · Seguir").bounding_box()
    for before, after in (("Seguir", "Calma"), ("Calma", "Energía"), ("Energía", "Seguir"), ("Seguir", "Calma")):
        control = button("Dirección · " + before)
        expect(control).to_be_enabled()
        expect(control).to_contain_text(before)
        # Feather renders a font glyph alongside the short label.
        glyph = control.text_content().replace(before, "").strip()
        assert len(glyph) == 1 and control.bounding_box() == energy_box
        icons.add(glyph)
        if os.getenv("DQUEUE_SHOTS"):
            control.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / f"energy-{width}-{before}.png")
        control.click()
        expect(button("Dirección · " + after)).to_be_visible()
    assert len(icons) == 3
    assert len(CALLS) == 1 and abs(page.evaluate("tabPlayer.state.position") - 90000) < 1500
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / f"player-{width}.png")
    # The history renders before sendSelection completes the player request.
    with page.expect_response(base + "/api/spotify/play"):
        if width == 1280:
            page.evaluate("tabPlayer.finish(true)")
        else:
            button("Siguiente en DQueue").click()
    expect(button("Reproducir Inicio")).to_contain_text("Ya pasó")
    assert CALLS == [("play", {"uris": [uri(i)]}) for i in (1, 3)]
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(3))
    with page.expect_response(base + "/api/spotify/play"):
        page.evaluate("tabPlayer.finish(false)")
    expect(button("Reproducir Tercera")).to_contain_text("Ya pasó")
    assert CALLS[-1] == ("play", {"uris": [uri(2)]})
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(2))
    page.evaluate("tabPlayer.finish(false)")
    expect(page.get_by_text("Playlist recorrida")).to_be_visible()
    expect(button("Valorar sesión")).to_be_enabled()
    expect(button("Encajó")).to_be_disabled()
    assert len(CALLS) == 3
    button("Valorar esta escucha").click()
    completed = 3 if width == 1280 else 2
    expect(page.get_by_text(f"{completed} completadas", exact=False)).to_contain_text(
        f"Mejor racha {completed}"
    )
    button("Cerrar").click()
    button("Biblioteca").click()
    button("Mis me gusta").click()
    expect(page.get_by_role("heading", name="Tus canciones guardadas")).to_be_visible()
    page.evaluate("tabPlayer.listeners.not_ready()")
    expect(page.get_by_role("alert")).to_contain_text("esta pestaña")
    assert page.evaluate("tabPlayer.closed")
    with page.expect_response(base + "/api/spotify/play"):
        button("Reproducir Inicio").click()
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
    expect(button("Pausar Spotify")).to_be_enabled()
    assert len(CALLS) == 4 and not page.evaluate("!!tabPlayer.closed")
    button("Repetir lista").click()
    button("Repetir canción").click()
    with page.expect_response(base + "/api/spotify/play"):
        page.evaluate("tabPlayer.finish(false)")
    assert len(CALLS) == 5 and CALLS[-1] == ("play", {"uris": [uri(1)]})
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
    button("Desactivar repetición").click()
    button("Añadir Tercera a la cola").click()
    # An unrelated change far from the end is not proof of a completion.
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(9))
    expect(button("Reanudar Spotify")).to_be_enabled()
    assert len(CALLS) == 5
    with page.expect_response(base + "/api/spotify/play"):
        button("Reanudar Spotify").click()
    with page.expect_response(base + "/api/spotify/control"):
        page.evaluate("uri=>tabPlayer.emit(uri,false,179500)", uri(1))
    assert CALLS[-1] == ("queue", uri(3))
    # A transition already performed by this player must not restart the song.
    page.evaluate("uri=>tabPlayer.emit(uri,false,150)", uri(3))
    expect(button("Reproducir Inicio")).to_contain_text("Ya pasó")
    assert CALLS[-2:] == [("play", {"uris": [uri(1)]}), ("queue", uri(3))]
    expect(button("Anterior en DQueue")).to_be_enabled()
    with page.expect_response(base + "/api/spotify/play"):
        button("Anterior en DQueue").click()
    assert CALLS[-1] == ("play", {"uris": [uri(1)]})
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
    with page.expect_response(base + "/api/spotify/control"):
        page.evaluate("uri=>tabPlayer.emit(uri,false,176000)", uri(1))
    assert CALLS[-1] == ("queue", uri(3))
    page.evaluate("uri=>tabPlayer.state.track_window.next_tracks=[{uri}]", uri(3))
    button("Siguiente en DQueue").click()
    expect(button("Reproducir Tercera")).to_have_attribute("aria-current", "true")
    assert page.evaluate("tabPlayer.skippedTo") == uri(3)
    assert CALLS[-1] == ("queue", uri(3))
    with page.expect_response(base + "/api/spotify/play"):
        button("Anterior en DQueue").click()
    page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
    button("Repetir lista").click()
    for n in (3, 2, 1):
        with page.expect_response(base + "/api/spotify/play"):
            page.evaluate("tabPlayer.finish(false)")
        assert CALLS[-1] == ("play", {"uris": [uri(n)]})
        page.evaluate("uri=>tabPlayer.emit(uri)", uri(n))
        expect(button("Pausar Spotify")).to_be_enabled()
    button("Repetir canción").click()
    button("Desactivar repetición").click()
    # The device changed tracks but omitted the player_state_changed callback.
    with page.expect_response(base + "/api/spotify/control"):
        page.evaluate("uri=>tabPlayer.emit(uri,false,179500)", uri(1))
    queued = CALLS[-1][1]
    assert queued in (uri(2), uri(3))
    count = len(CALLS)
    page.evaluate("""uri=>{
        tabPlayer.state.track_window.current_track={uri};
        tabPlayer.state.position=400;
    }""", queued)
    expect(button("Reproducir Inicio")).to_contain_text("Ya pasó")
    assert len(CALLS) == count
    # A silent rewind to zero must not start the same song over by default.
    with page.expect_response(base + "/api/spotify/control"):
        page.evaluate("uri=>tabPlayer.emit(uri,false,179500)", queued)
    last = uri(3) if queued == uri(2) else uri(2)
    assert CALLS[-1] == ("queue", last)
    with page.expect_response(base + "/api/spotify/play"):
        page.evaluate("tabPlayer.state.position=0")
    assert CALLS[-1] == ("play", {"uris": [last]})
    page.evaluate("uri=>tabPlayer.emit(uri)", last)
    expect(button("Pausar Spotify")).to_be_enabled()
    button("Biblioteca").click()
    expect(button("Pausar Spotify")).to_be_visible()
    button("Desconectar").click()
    expect(button("Conectar Spotify")).to_be_visible()
    assert page.evaluate("tabPlayer.closed")
    page.reload()
    expect(button("Conectar Spotify")).to_be_visible()
    assert not errors, errors
    assert all(p.startswith("/api/spotify/") for p in requests if p.startswith("/api/"))
    page.close()
    print(f"Spotify web {width}px OK")


def hosted(browser, tmp):
    decisions = []
    pepper = tmp / "pepper"
    pepper.write_bytes(os.urandom(32))
    with patch.dict(
        os.environ, DQUEUE_MOBILE_PEPPER_FILE=str(pepper), DQUEUE_MOBILE_CLIENT_ID="d" * 32
    ):
        api = TestClient(mobile.create_app(tmp / "sync.sqlite3"))
    dist = Path("client/dist")
    reads, held, uploads = [], [], []
    total = 2500
    hold = True
    replaced = False
    broken = False

    def saved_page(route, headers, offset):
        response = {"total": total, "offset": offset, "items": [], "next": None}
        for n in range(offset, min(offset + 50, total)):
            t = {
                "name": f"Canción {n}",
                "artists": [{"name": "Artista"}],
                "album": {"name": "Álbum"},
                "type": "track",
                "id": f"{n:022d}",
                "duration_ms": 183000,
            }
            if n == 1:
                t.update(is_playable=False, restrictions={"reason": "market"})
            if n in (0, 2):
                t["artists"] = [{"name": "Yad"}]
            if n == 3:
                t.update(name="ATRAVESAO", artists=[{"name": "Rey Quinto"}, {"name": "Peso Pluma"}])
            if n == 10:
                t["artists"] = [{"name": "Peso Pluma"}]
            if n in (3, 512):
                t["external_ids"] = {"isrc": f"XXAAA26{n:05d}"}
            if replaced and n == 0:
                t.update(id="9" * 22, name="Nueva incorporación")
            response["items"].append(
                {
                    "track": None if broken and n == 2 else t,
                    "added_at": "2026-12-21T12:30:00Z",
                }
            )
        if offset + 50 < total:
            response["next"] = "https://api.spotify.com/v1/me/tracks?offset=" + str(offset + 50)
        route.fulfill(json=response, headers=headers)

    browser_context = browser.new_context()
    errors = []
    sessions = []
    web_access = set()
    revoked = set()

    def new_page():
        result = browser_context.new_page()
        result.set_default_timeout(12000)
        result.on("pageerror", lambda error: errors.append(str(error)))
        result.add_init_script("window.__initialSessionStorageLength = sessionStorage.length")
        return result

    page = new_page()

    def assert_no_stored_tokens():
        stored = page.evaluate("JSON.stringify([localStorage, sessionStorage])").lower()
        assert not any(value in stored for value in ("refresh_token", "access_token", "sync_token", '"refresh"'))

    def button(name):
        return page.get_by_role("button", name=name, exact=True)

    def route_request(route):
        req = route.request
        url = urlsplit(req.url)
        if req.url == SDK_URL:
            return route.fulfill(content_type="application/javascript", body=SDK)
        if url.hostname == "accounts.spotify.com":
            params = parse_qs(url.query)
            assert SCOPES.issubset(params["scope"][0].split())
            assert params["redirect_uri"] == [mobile_auth.WEB_CALLBACK]
            assert params["code_challenge_method"] == ["S256"]
            callback = mobile_auth.WEB_CALLBACK + "?code=test&state=" + params["state"][0]
            return route.fulfill(
                content_type="text/html",
                body=f"<script>location.replace({json.dumps(callback)})</script>",
            )
        if url.hostname == "api.spotify.com":
            headers = {
                "access-control-allow-origin": "*",
                "access-control-allow-headers": "authorization,content-type",
                "access-control-allow-methods": "GET,PUT,POST",
            }
            if req.method == "OPTIONS":
                return route.fulfill(status=204, headers=headers)
            if url.path == "/v1/me/tracks":
                query = parse_qs(url.query)
                assert int(query["limit"][0]) == 50
                offset = int(query["offset"][0])
                reads.append(offset)
                if offset == 50 and hold:
                    held.append((route, headers, offset))
                    return
                return saved_page(route, headers, offset)
            r = respond(
                httpx.Request(req.method, req.url, headers=req.headers, content=req.post_data)
            )
            return route.fulfill(status=r.status_code, headers=headers, body=r.content)
        assert url.hostname == "dqueue.salguerosantiago.dev"
        if url.path == "/web/":
            return route.fulfill(path=dist / "index.html")
        if url.path == "/assets/languages-20261210.bin":
            return route.fulfill(body=b"XXAAA2600003enXXAAA2600512es")
        if url.path.startswith(("/_expo/", "/assets/")):
            return route.fulfill(path=dist / url.path[1:])
        if url.path == "/catalog.bin":
            return route.fulfill(body=b"".join(
                f"XXAAA26{n:05d}".encode() + bytes([115, 200, 50, 16, 0, 0, 0, 0, 0])
                for n in (3, 512)
            ))
        if url.path == "/api/mobile/changes":
            return route.fulfill(content_type="text/event-stream", body="data: ready\n\n")
        assert url.path.startswith("/api/mobile/")
        if url.path.endswith("/events"):
            assert not any(x in req.post_data for x in ("spotify:", "Canción", "Viaje", "access_token"))
            decisions.extend(req.post_data_json["events"])
        if url.path.endswith("/library") and req.post_data_json.get("data"):
            assert not any(key in req.post_data for key in ("Canción", "spotify:", "Artista"))
            uploads.append(req.post_data_json["key"])
        headers = req.all_headers()
        if url.path in ("/api/mobile/session", "/api/mobile/logout"):
            assert headers.get("origin") == "https://dqueue.salguerosantiago.dev"
            assert headers.get("x-dqueue-web") == "1"
        # The TestClient must not invent a session independently of the browser.
        api.cookies.clear()
        try:
            r = api.request(req.method, url.path, headers=headers, content=req.post_data)
        finally:
            api.cookies.clear()
        if url.path == "/api/mobile/session":
            sessions.append((req.post_data_json, r.status_code))
            if r.is_success:
                assert "refresh_token" not in r.json()
                assert r.json().get("access_token") and r.json().get("sync_token")
                web_access.add("Bearer " + r.json()["sync_token"])
        if url.path == "/api/mobile/logout" and r.is_success:
            revoked.update(web_access)
        # The second tab can still have a sync request in flight at logout.
        if headers.get("authorization") in revoked:
            assert r.status_code == 401
        elif not r.is_success and not (url.path == "/api/mobile/session" and r.status_code == 401):
            errors.append((url.path, r.status_code))
        response_headers = {"content-type": "application/json"}
        if "set-cookie" in r.headers:
            response_headers["set-cookie"] = r.headers["set-cookie"]
        return route.fulfill(status=r.status_code, body=r.content, headers=response_headers)

    page.context.route("**/*", route_request)
    token = httpx.Response(
        200, json={"access_token": "test", "refresh_token": "refresh", "expires_in": 3600}
    )
    profile = httpx.Response(200, json={"account_id": "same"})
    CALLS.clear()
    with (
        patch.object(mobile_auth, "_post", return_value=token),
        patch.object(mobile_auth, "_profile", return_value=profile),
    ):
        phone = api.post(
            "/api/mobile/session", json={"code": "phone", "code_verifier": "k" * 64}
        ).json()

        def stored_counts(*stores):
            return page.evaluate("""([owner, names]) => new Promise((resolve, reject) => {
              const open = indexedDB.open('dqueue-spotify-' + owner);
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result, tx = db.transaction(names);
                const counts = names.map(name => tx.objectStore(name).count());
                tx.oncomplete = () => { db.close(); resolve(counts.map(n => n.result)); };
              };
            })""", [phone["owner"], stores])

        def phone_queue(action):
            return api.post(
                "/api/mobile/queue",
                headers={"Authorization": "Bearer " + phone["sync_token"]},
                json={"device": "1" * 32, "action": action},
            ).json()

        phone_queue("claim")
        context = {
            hashlib.sha256(f"recordings-v1|XXAAA26{n:05d}".encode()).hexdigest():
                {"genres": ["jazz"], "weight": 0.6}
            for n in (3, 512)
        }
        (tmp / f"spotify-{phone['owner']}.genres.json").write_text(json.dumps(context))
        with page.expect_response(lambda r: r.url.endswith("/api/mobile/session") and r.status == 401):
            page.goto(mobile_auth.WEB_CALLBACK)
        expect(button("Conectar Spotify")).to_be_visible()
        assert any(body == {"platform": "web"} and status == 401 for body, status in sessions)
        button("Conectar Spotify").click()
        expect(button("Tomar el control")).to_be_visible()
        assert page.url == mobile_auth.WEB_CALLBACK
        assert any(body.get("code") == "test" and body.get("code_verifier")
                   and body.get("platform") == "web" and status == 200 for body, status in sessions)
        assert_no_stored_tokens()
        cookies = [c for c in browser_context.cookies() if c["name"] == "__Host-dqueue"]
        assert len(cookies) == 1 and cookies[0]["secure"] and cookies[0]["httpOnly"]
        assert cookies[0]["sameSite"] == "Strict" and cookies[0]["path"] == "/"
        assert cookies[0]["expires"] > 0 and "__Host-dqueue" not in page.evaluate("document.cookie")
        with page.expect_response(
            lambda r: "/me/tracks?" in r.url and "offset=2450" in r.url, timeout=30000
        ):
            button("Mis me gusta").click()
            expect(button("Reproducir Canción 0")).to_be_visible()
            assert reads == [0, 50] and held
            button("Reproducir ATRAVESAO").click()
            expect(page.get_by_role("alert")).to_contain_text("Toma el control")
            assert not CALLS
            button("Tomar el control").click()
            expect(button("Tomar el control")).to_have_count(0)
            button("Reproducir ATRAVESAO").click()
            next_up = page.get_by_role("button", name="Escuchar ahora", exact=False)
            expect(next_up.first).to_contain_text("Canción 10")
            assert CALLS == [("play", {"uris": [f"spotify:track:{3:022d}"]})]
            page.evaluate("uri=>tabPlayer.emit(uri)", f"spotify:track:{3:022d}")
            expect(button("Pausar Spotify")).to_be_enabled()
            hold = False
            with page.expect_response(
                lambda r: r.url.endswith("/library") and r.request.post_data_json.get("data"),
                timeout=30000,
            ):
                saved_page(*held.pop())
        expect(page.get_by_text("2499 canciones", exact=True)).to_be_visible(timeout=10000)
        expect(next_up.first).to_contain_text("Canción 512", timeout=15000)
        assert len(CALLS) == 1
        expect(button("Aleatorio")).to_have_count(0)
        ordered = next_up.all_inner_texts()
        assert len(ordered) == len(set(ordered)) == 8
        button("Dirección · Seguir").click()
        expect(next_up.first).to_contain_text("Canción 512")
        assert len(CALLS) == 1
        button("Idioma").click()
        expect(button("Español")).to_be_visible()
        if os.getenv("DQUEUE_SHOTS"):
            page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "languages.png", animations="disabled")
        with page.expect_response(lambda r: r.url.endswith("/queue") and
                                  (r.request.post_data_json.get("queue") or {}).get("language") == "es"):
            button("Español").click()
        assert phone_queue("read")["queue"]["language"] == "es"
        expect(next_up).to_have_count(1)
        expect(next_up.first).to_contain_text("Canción 512")
        button("Idioma · Español").click()
        button("Todos los idiomas").click()
        expect(next_up).to_have_count(8)
        assert len(CALLS) == 1
        print("Anchor, artist fallback and background reordering without replay OK")
        button("Valorar sesión").click()
        expect(page.get_by_text("2 con estilo", exact=False)).to_be_visible()
        button("Cerrar").click()
        assert reads == list(range(0, total, 50)) and len(uploads) == 1
        assert stored_counts("spotify-cache") == [0]
        assert phone_queue("read")["saved"]
        assert len(page.context.pages) == 1
        if os.getenv("DQUEUE_SHOTS"):
            page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "likes.png")
        button("Ver 1 entrada omitida").click()
        expect(page.get_by_text("Restricción de región")).to_be_visible()
        button("Cerrar").click()
        with page.expect_response(lambda r: "/me/player/queue?" in r.url and r.request.method == "POST"):
            page.evaluate("uri=>tabPlayer.emit(uri,false,175000)", f"spotify:track:{3:022d}")
        assert CALLS[-1] == ("queue", f"spotify:track:{512:022d}")
        with page.expect_response(
            lambda r: r.url.endswith("/events") and r.request.method == "POST"
            and any(e["kind"] == "skip" and e.get("phase") == "result"
                    for e in r.request.post_data_json["events"])
        ) as skipped:
            button("Siguiente en DQueue").click()
        assert skipped.value.status == 200
        assert any(e["kind"] == "skip" and e.get("phase") == "result"
                   and e.get("position_ms") == 175000 and e.get("duration_ms") == 180000
                   for e in decisions)
        button("Viaje").click()
        expect(button("Reproducir Privada")).to_have_count(0)
        CALLS.clear()
        button("Añadir Tercera a la cola").click()
        with page.expect_response(
            lambda r: (
                r.url.endswith("/queue")
                and r.request.post_data_json.get("queue", {}).get("current_id") == 1
            )
        ):
            button("Reproducir Inicio").click()
        assert CALLS == [("play", {"uris": [uri(1)]})]
        received = phone_queue("claim")
        assert received["blocked"] and received["queue"]["manual_queue"] == [3]
        page.evaluate("uri=>tabPlayer.emit(uri)", uri(1))
        expect(button("Pausar Spotify")).to_be_enabled()
        with page.expect_response(
            lambda r: (
                r.url.endswith("/queue")
                and r.request.post_data_json.get("queue", {}).get("current_id") == 3
            )
        ):
            page.evaluate("tabPlayer.finish(true)")
        page.wait_for_function("!document.querySelector('[aria-label=\"Anterior en DQueue\"]').disabled")
        assert CALLS == [("play", {"uris": [uri(i)]}) for i in (1, 3)]
        phone_queue("take")
        page.evaluate("uri=>tabPlayer.emit(uri)", uri(3))
        page.evaluate("tabPlayer.finish(false)")
        expect(page.get_by_role("alert")).to_contain_text("Toma el control")
        page.close()
        page = new_page()
        with page.expect_response(lambda r: r.url.endswith("/api/mobile/session") and r.status == 200):
            page.goto(mobile_auth.WEB_CALLBACK)
        expect(button("Tomar el control")).to_be_visible()
        assert page.evaluate("window.__initialSessionStorageLength") == 0
        assert any(body == {"platform": "web"} and status == 200 for body, status in sessions)
        assert_no_stored_tokens()
        button("Retomar cola").click()
        expect(button("Reproducir Inicio")).to_be_visible()
        expect(button("Tomar el control")).to_be_visible()
        assert len(CALLS) == 2
        second = new_page()
        second.goto(mobile_auth.WEB_CALLBACK)
        expect(second.get_by_role("button", name="Desconectar")).to_be_visible()
        with page.expect_response(lambda r: r.url.endswith("/api/mobile/logout") and r.request.method == "POST"):
            button("Desconectar").click()
        expect(button("Conectar Spotify")).to_be_visible()
        expect(second.get_by_role("button", name="Conectar Spotify")).to_be_visible()
        second.close()
        assert not any(c["name"] == "__Host-dqueue" for c in browser_context.cookies())
        assert stored_counts("spotify-cache", "personal", "shared-catalog") == [0, 0, 0]
        assert not phone_queue("read")["blocked"]
        assert_no_stored_tokens()
        page.close()
        page = new_page()
        prior_sessions = len(sessions)
        with page.expect_response(lambda r: r.url.endswith("/api/mobile/session") and r.status == 401):
            page.goto(mobile_auth.WEB_CALLBACK)
        expect(button("Conectar Spotify")).to_be_visible()
        assert page.evaluate("window.__initialSessionStorageLength") == 0
        assert any(body == {"platform": "web"} and status == 401
                   for body, status in sessions[prior_sessions:])
        page.evaluate("window.open=()=>null")
        button("Conectar Spotify").click()
        button("Mis me gusta").click()
        expect(page.get_by_text("2499 canciones", exact=True)).to_be_visible(timeout=15000)
        assert len(reads) == 50, (
            "Cache cleared by logout should be recovered from private account cache"
        )
        print("2500 likes: first page usable before second, 50 pages once, 0 rereads")
        button("Cambios de Mis me gusta").click()
        expect(page.get_by_text("Sin cambios desde", exact=False)).to_be_visible()
        button("Cerrar").click()
        page.add_init_script("const realNow = Date.now; Date.now = () => realNow() + 21660000")
        with page.expect_response(lambda r: "/me/tracks?" in r.url):
            page.reload()
        expect(button("Mis me gusta")).to_be_visible()
        expect(page.get_by_text("Actualizando tu biblioteca…")).to_have_count(0)
        assert len(reads) == 51 and uploads.count(uploads[0]) == 1
        replaced = True
        with page.expect_response(
            lambda r: r.url.endswith("/library") and r.request.post_data_json.get("data"),
            timeout=30000,
        ):
            button("Actualizar biblioteca").click()
        expect(page.get_by_text("Mis me gusta · 2500 de 2500 entradas")).to_have_count(0)
        button("Cambios de Mis me gusta").click()
        expect(page.get_by_text("Baja detectada", exact=False)).to_be_visible()
        expect(page.get_by_text("Añadida ·", exact=False)).to_be_visible()
        expect(page.get_by_text("Nueva incorporación · Yad", exact=True)).to_be_visible()
        expect(page.get_by_text("Canción 0 · Yad", exact=True)).to_be_visible()
        if os.getenv("DQUEUE_SHOTS"):
            page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "changes.png")
        button("Cerrar").click()
        before = len(uploads)
        broken = True
        with page.expect_response(lambda r: "/me/tracks?" in r.url and "offset=2450" in r.url):
            button("Actualizar biblioteca").click()
        expect(page.get_by_text("Mis me gusta · 2500 de 2500 entradas")).to_have_count(0)
        assert len(uploads) == before
        print("Membership baseline, 1-page check, equal-size swap and incomplete scan OK")
        assert decisions and all(e["surface"] == "web" for e in decisions)
        assert {"direction", "queue", "play", "finish"} <= {e["kind"] for e in decisions}
        assert not any(e["kind"] == "shuffle" for e in decisions)
        intents = {e['attempt'] for e in decisions if e.get('phase') == 'intent'}
        assert any(e.get('phase') == 'result' and e.get('outcome') == 'failed'
                   and e['attempt'] in intents for e in decisions)
        assert any(e["kind"] == "finish" and e["previous"] == 1 and e["current"] == 3
                   and e["automatic"] == 0 for e in decisions)
        assert any(e["kind"] == "started" and e.get("track_key") and e.get("current_key") == e["track_key"]
                   for e in decisions)
        assert any(e["kind"] == "finish" and e.get("phase") == "result"
                   and e.get("end_signal") == "player" and e.get("source_key")
                   and len(e["planned_keys"]) == len(e["planned"]) > 0 for e in decisions)
        # The APK sends only an account-scoped playlist key, order and positions.
        # Follow the same path on a narrow browser and verify the actual selection.
        page.close()
        page = new_page()
        page.set_viewport_size({"width": 375, "height": 800})
        source = hashlib.sha256(f"playlist|{phone['owner']}|{PLAYLIST}".encode()).hexdigest()
        order = hashlib.sha256((source + "|" + "|".join(uri(i) for i in (1, 2, 3))).encode()).hexdigest()
        CALLS.clear()
        page.goto(mobile_auth.WEB_CALLBACK + f"#dq={source}.{order}.2.1.es")
        expect(button("Idioma · Español")).to_be_visible()
        expect(button("Reproducir Segunda")).to_have_attribute("aria-current", "true")
        assert page.url == mobile_auth.WEB_CALLBACK and not CALLS
        button("Tomar el control").click()
        expect(button("Tomar el control")).to_have_count(0)
        button("Reproducir Segunda").click()
        expect(button("Reanudar Spotify")).to_be_enabled()
        assert CALLS == [("play", {"uris": [uri(2)]})]
        with page.expect_response(lambda r: "/me/player/queue?" in r.url and r.request.method == "POST"):
            page.evaluate("uri=>tabPlayer.emit(uri,false,179800)", uri(2))
        assert CALLS[-1] == ("queue", uri(1))
        page.evaluate("uri=>tabPlayer.emit(uri,false,100)", uri(1))
        expect(button("Reproducir Segunda")).to_contain_text("Ya pasó")
        button("Pausar Spotify").click()
        button("No encajó").click()
        expect(button("No encajó")).to_have_attribute("aria-pressed", "true")
        button("Valorar esta escucha").click()
        expect(page.get_by_text("Segunda · Artista · Completada", exact=True)).to_be_visible()
        button("Encajó · Segunda").click()
        expect(button("No encajó · Inicio")).to_have_attribute("aria-pressed", "true")
        if os.getenv("DQUEUE_SHOTS"):
            page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "fits.png", animations="disabled")
        button("No encajó · Inicio").click()
        expect(button("No encajó · Inicio")).to_have_attribute("aria-pressed", "false")
        button("Encajó · Inicio").click()
        button("Cerrar").click()
        expect(button("Encajó")).to_have_attribute("aria-pressed", "true")
        button("Valorar sesión").click()
        expect(button("Encajó · Segunda")).to_have_attribute("aria-pressed", "true")
        expect(button("Encajó · Inicio")).to_have_attribute("aria-pressed", "true")
        button("Satisfacción 4").click()
        button("Esfuerzo 2").click()
        page.get_by_label("Comentario", exact=True).fill("La transición fue brusca")
        if os.getenv("DQUEUE_SHOTS"):
            page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "comment.png", animations="disabled")
        with page.expect_response(lambda r: r.url.endswith("/events") and r.request.method == "POST"
                                  and any(e.get("comment") == "La transición fue brusca" for e in r.request.post_data_json["events"])) as rated:
            button("Guardar valoración").click()
        assert rated.value.status == 200
        marks = [e for e in decisions if e["kind"] == "song_fit"]
        assert len(marks) == 4 and all(e.get("track_key") for e in marks)
        assert {e.get("rating") for e in marks if e["track"] == 1} == {None,"like","dislike"}
        assert any(e["kind"] == "review" and e["satisfaction"] == 4 and e["effort"] == 2 for e in decisions)
        assert any(e.get("comment") == "La transición fue brusca" for e in decisions)
        assert len([e for e in decisions if e["kind"] == "review"]) == 1
        assert any(e.get("language") == "es" and e["kind"] == "review" for e in decisions)
        button("Valorar sesión").click()
        expect(page.get_by_label("Comentario", exact=True)).to_have_value("La transición fue brusca")
        button("Cerrar").click()
        assert any(e.get("end_signal") == "transition" and e.get("phase") == "result" for e in decisions)
        assert len(CALLS) == 2
        page.goto(mobile_auth.WEB_CALLBACK + f"#dq={source}.{'0' * 64}.2")
        page.reload()
        expect(page.get_by_role("alert")).to_contain_text("La playlist cambió")
        assert len(CALLS) == 2
        assert page.evaluate("document.body.scrollWidth <= innerWidth")
        assert not errors, errors
    browser_context.close()
    print("Hosted web + mobile handoff OK")


def main():
    transport = SimpleNamespace(
        Client=lambda **kw: httpx.Client(transport=httpx.MockTransport(respond), **kw)
    )
    with socket.socket() as sock, patch.object(spotify, "httpx", transport):
        sock.bind(("127.0.0.1", 0))
        base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        os.environ["DQUEUE_SPOTIFY_CLIENT_ID"] = "test"
        os.environ["DQUEUE_SPOTIFY_REDIRECT"] = base + "/api/spotify/callback"
        server = uvicorn.Server(uvicorn.Config(create_app(), log_level="warning"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 15
            while not server.started:
                if not thread.is_alive() or time.monotonic() > deadline:
                    raise RuntimeError("API failed to start")
                time.sleep(0.05)
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel=os.getenv("DQUEUE_BROWSER", "chrome"))
                with tempfile.TemporaryDirectory() as tmp:
                    hosted(browser, Path(tmp))
                for width in (1280, 375):
                    check(browser, base, width)
                browser.close()
        finally:
            server.should_exit = True
            thread.join(timeout=10)


if __name__ == "__main__":
    main()
