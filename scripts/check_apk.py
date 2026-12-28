"""Smoke test the signed APK's Expo assets with the real API and simulated Spotify."""

import base64
import hashlib
import io
import json
import os
import re
import tempfile
import wave
import zipfile
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from fastapi.testclient import TestClient
from playwright.sync_api import expect, sync_playwright

APK = Path(os.environ.get("DQUEUE_TEST_APK", "client/apk/out/DQueue.apk"))
HOME = "http://127.0.0.1:8000/"
TYPES = {
    "html": "text/html",
    "js": "text/javascript",
    "webp": "image/webp",
    "png": "image/png",
    "ttf": "font/ttf",
    "bin": "application/octet-stream",
}
TRACK = "spotify:track:" + "A" * 22


def mobile_paths(apk):
    # Chrome runs only the assets. Enforce the WebView's compiled path filter too.
    dex = apk.read("classes.dex")
    assert b"Lcom/spotify/android/appremote/api/SpotifyAppRemote;" in dex
    assert b"Ldev/dqueue/app/SpotifyPlayback;" in dex
    filters = re.findall(rb"/api/mobile/\([a-z|]+\)", dex)
    assert len(filters) == 1, "Expected one mobile path filter in MainActivity"
    pattern = re.compile(filters[0].decode("ascii"))
    for path in ("/api/mobile/queue", "/api/mobile/library"):
        assert pattern.fullmatch(path), f"Android WebView blocks {path}"
    return pattern


def check(browser, api, apk):
    allowed = mobile_paths(apk)
    page = browser.new_page(
        viewport={"width": 360, "height": 740}, user_agent="DQueueAndroid/1", has_touch=True
    )
    page.set_default_timeout(15000)
    errors, calls, playback = [], [], []
    decisions = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    auth = {}
    retries = []
    gaps_sent = []
    proposed = []
    sync_requests = []
    streams = []
    totals = []
    sources_read = []
    library_reads = []
    ratings = []
    playlist_reads = []
    playlist_pages = []
    fail_claim = False
    playback_error = None
    live = None
    replacements = []
    version = "C-v1"
    scanning = ""
    available = 23
    cors = {"Access-Control-Allow-Origin": "*"}

    def route_request(route):
        request = route.request
        url = urlsplit(request.url)
        if request.url.startswith(HOME):
            assert not url.path.startswith("/api/"), "The APK contacted the PC"
            file = url.path[1:] or "index.html"
            if "assets/" + file not in apk.namelist():
                return route.fulfill(status=404)
            return route.fulfill(
                body=apk.read("assets/" + file),
                content_type=TYPES[file.split(".")[-1]],
                headers={
                    "Content-Security-Policy": "default-src 'none'; script-src 'self'; "
                    "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
                    "font-src 'self' data:; media-src blob:; connect-src 'self' https: blob:"
                },
            )
        if url.hostname == "dqueue.salguerosantiago.dev":
            if url.path == "/version.json":
                assert request.method == "GET" and "authorization" not in request.headers
                return route.fulfill(
                    json={"code": available, "version": "0.16.1" if available == 23 else "0.17.0"},
                    headers=cors,
                )
            assert allowed.fullmatch(url.path), f"Android WebView blocks {url.path}"
            headers = {"origin": HOME.rstrip("/")}
            if request.method == "OPTIONS":
                headers["access-control-request-method"] = request.headers.get(
                    "access-control-request-method", "POST"
                )
                headers["access-control-request-headers"] = "authorization,content-type"
            else:
                for h in ("authorization", "content-type"):
                    if h in request.headers:
                        headers[h] = request.headers[h]
                if url.path.endswith("/events"):
                    batch = request.post_data_json["events"]
                    assert all(e["surface"] in {"local", "android"} for e in batch)
                    local = [e for e in batch if e["surface"] == "local"]
                    if local:
                        calls.append(local)
                    decisions.extend(e for e in batch if e["surface"] == "android")
                    assert not any(
                        x in request.post_data
                        for x in ("spotify", "Inicio", "Local", "blob:", "Segunda", "alice", "bob")
                    )
                    assert not headers["authorization"].startswith("Bearer test-")
            if request.method == "GET" and url.path.endswith("/changes"):
                sync_requests.append(url.path)
                assert headers["authorization"].startswith("Bearer ") and not url.query
                streams.append(route)
                return
            if (
                fail_claim
                and request.method == "POST"
                and url.path.endswith("/queue")
                and request.post_data_json.get("action") == "claim"
            ):
                return route.abort()
            if request.method == "POST" and url.path.endswith(
                ("/feelings", "/research", "/events")
            ):
                sync_requests.append(url.path)
            response = api.request(
                request.method, url.path, headers=headers, content=request.post_data
            )
            if request.method == "POST" and url.path.endswith("/queue"):
                assert response.status_code == 200
                assert not any(x in request.post_data for x in ("spotify:", "Inicio", "Viaje", "Local"))
            if request.method == "POST" and url.path.endswith("/feelings"):
                assert response.status_code == 200
                observations = request.post_data_json["observations"]
                if "coverage" in request.post_data_json:
                    summary = request.post_data_json["coverage"]
                    assert all(type(v) in (int, bool) for v in summary.values())
                    totals.append(summary)
                if observations:
                    assert not any(
                        k in request.post_data
                        for k in ("spotify", "ZZZZZ9999999", "alice", "Viaje")
                    )
                    ratings.append(observations)
                    if len(ratings) == 1:
                        return route.abort()
            if request.method == "POST" and url.path.endswith("/research"):
                assert response.status_code == 200
                batch = request.post_data_json
                assert (
                    set(batch) == {"gaps", "after", "pool", "emotion", "context"}
                    and batch["emotion"] is True
                    and batch["pool"] == "recordings-v1"
                )
                for gap in batch["gaps"]:
                    if "proposal" in gap:
                        assert gap.pop("proposal") == {
                            "isrc": "ZZZZZ9999999",
                            "duration_ms": 213000,
                        }
                        proposed.append(gap["key"])
                    assert set(gap) == {"key", "coded", "missing"}
                assert not any(
                    t in request.post_data
                    for t in ("spotify", "Inicio", "Viaje", "AAA201704195", "Sin datos")
                )
                if batch["gaps"]:
                    gaps_sent.append(batch["gaps"])
                    if len(gaps_sent) == 1:
                        return route.abort()
            if request.method == "POST" and url.path.endswith("/events"):
                assert response.status_code == 200
                if local and len(calls) == 1:
                    return route.abort()
            return route.fulfill(
                status=response.status_code, headers=dict(response.headers), body=response.content
            )
        if url.hostname == "accounts.spotify.com" and url.path == "/authorize":
            auth.update(parse_qs(url.query))
            assert auth["client_id"] == ["d" * 32] and auth["show_dialog"] == ["true"]
            assert auth["redirect_uri"] == ["dev.dqueue.app.spotify://callback"]
            assert auth["code_challenge_method"] == ["S256"]
            return route.fulfill(status=204)
        if request.method == "OPTIONS":
            return route.fulfill(
                status=204,
                headers={
                    **cors,
                    "Access-Control-Allow-Methods": "PUT,POST,GET",
                    "Access-Control-Allow-Headers": "authorization,content-type",
                },
            )
        assert url.hostname == "api.spotify.com"
        assert request.headers["authorization"] in {
            "Bearer test-access-alice",
            "Bearer test-access-bob",
        }
        if url.path == "/v1/me/playlists":
            library_reads.append(url.query)
        if url.path == "/v1/me/player/pause":
            assert request.method == "PUT"
            return route.fulfill(status=204, headers=cors)
        if url.path == "/v1/me/player":
            return route.fulfill(json=live, headers=cors) if live else route.fulfill(status=204, headers=cors)
        if url.path == "/v1/me/player/play":
            if request.post_data and "position_ms" in request.post_data_json:
                assert parse_qs(url.query) == {"device_id": ["phone"]}
                replacements.append(request.post_data_json)
                return route.fulfill(status=204, headers=cors)
            playback.append(request.post_data_json["uris"] if request.post_data else None)
            if playback_error:
                return route.fulfill(status=404, json={"error": playback_error}, headers=cors)
            return route.fulfill(status=204, headers=cors)
        if url.path.endswith("/items") or url.path == "/v1/me/tracks":
            sources_read.append(url.path)
        if url.path.endswith(("C" * 22 + "/items", "D" * 22 + "/items")):
            items = []
        elif url.path == "/v1/me/playlists":
            items = [{"id": "B" * 22, "name": "Viaje"}]
        else:
            assert url.path in ("/v1/me/tracks", f"/v1/playlists/{'B' * 22}/items")
            items = [
                {
                    key: {
                        "name": name,
                        "artists": [{"name": "Artista"}],
                        "type": "track",
                        "uri": uri,
                        "external_ids": {"isrc": isrc},
                    }
                }
                for key, name, uri, isrc in [
                    ("track", "Inicio", TRACK, "AAA201704195"),
                    ("item", "Fiesta", TRACK[:-1] + "Z", " ad-a01-08-18304 "),
                    ("item", "Pausa", TRACK[:-1] + "Q", "AAA201704192"),
                ]
            ]
            if url.path == "/v1/me/tracks":
                for suffix, title, code in [
                    ("S", "Sin código", None),
                    ("X", "Sin datos", "ZZZZZ9999999"),
                ]:
                    items.append(
                        {
                            "track": {
                                "name": title,
                                "duration_ms": 213000,
                                "type": "track",
                                "uri": TRACK[:-1] + suffix,
                                "external_ids": {"isrc": code},
                            }
                        }
                    )
        if scanning:
            offset = int(parse_qs(url.query)["offset"][0])
            limit = int(parse_qs(url.query)["limit"][0])
            assert limit == (100 if "/playlists/" in url.path else 50), (url.path, limit)
            if url.path == "/v1/me/playlists":
                items[0]["snapshot_id"] = "B-v1"
                items.append({"id": "C" * 22, "name": "Otra lista", "snapshot_id": version})
                if scanning == "art":
                    items.insert(0, {"id": "D" * 22, "name": "Nueva", "snapshot_id": "D-v1"})
            if "/playlists/" in url.path:
                playlist_reads.append(url.path)
                playlist_pages.append((url.path, offset))
            if url.path == "/v1/me/tracks":
                if scanning == "large":
                    limit = int(parse_qs(url.query)["limit"][0])
                    assert limit == 50
                    n = 10001
                    stop = min(n, offset + limit)
                    rows = [
                        {"track": {"type": "track", "id": f"{i:022d}", "name": f"Pista {i}"}}
                        for i in range(offset, stop)
                    ]
                    return route.fulfill(
                        json={
                            "items": rows,
                            "total": n,
                            "offset": offset,
                            "next": request.url.split("?")[0] + f"?offset={stop}"
                            if stop < n
                            else None,
                        },
                        headers=cors,
                    )
                if scanning != "incremental":
                    items[0]["track"].pop("external_ids")
            elif url.path.endswith("C" * 22 + "/items"):
                if scanning == "all" and offset == 2 and not retries:
                    retries.append(offset)
                    return route.fulfill(
                        status=429,
                        headers={
                            **cors,
                            "Retry-After": "1",
                            "Access-Control-Expose-Headers": "Retry-After",
                        },
                    )
                if scanning == "denied":
                    return route.fulfill(status=403, headers=cors)
                if scanning == "limited":
                    return route.fulfill(status=429, headers=cors)
                items = [
                    {
                        "item": {
                            "type": "track",
                            "uri": TRACK[:-1] + "F",
                            "external_ids": {"isrc": "ADA010818304"},
                        }
                    },
                    {"item": {"type": "track", "uri": TRACK[:-1] + "S"}},
                    {"item": {"type": "episode"}},
                    None,
                    {"item": {"type": "track", "is_local": True}},
                ]
            size = 1 if url.path == "/v1/me/playlists" else 2
            next_url = (
                request.url.split("?")[0] + f"?offset={offset + size}"
                if offset + size < len(items)
                else None
            )
            return route.fulfill(
                json={
                    "items": items[offset : offset + size],
                    "next": next_url,
                    "offset": offset,
                    "total": len(items),
                },
                headers=cors,
            )
        route.fulfill(json={"items": items, "next": None}, headers=cors)

    page.route("**/*", route_request)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    page.add_init_script("""window.DQueueVault = {
        diagnostics: visible => {window.diagnosticsVisible=visible;},
        wifi: () => sessionStorage.getItem("cell")!=="true",
        playback: (title,playing,ms,total) => {window.localPlayer={title,playing,ms,total};},
        takeLogin: () => {const data=sessionStorage.getItem("pendingGrant"); sessionStorage.removeItem("pendingGrant"); return data||"";},
        read: () => sessionStorage.getItem('fakeKeystore') || '',
        save: value => { sessionStorage.setItem('fakeKeystore',value); return true; }
    };
    window.phonePlayback=[];
    window.DQueueSpotify={play:(id,clientId,uris)=>{
        window.phonePlayback.push({clientId,uris:JSON.parse(uris)});
        const status=window.phonePlaybackResult || 'ok';
        dispatchEvent(new CustomEvent('dqueue-spotify',{detail:{id,status}}));
    },cancel:()=>{}};
    """)
    import httpx

    from dqueue import mobile_auth

    def grant(data):
        assert data["client_id"] == "d" * 32 and "client_secret" not in data
        if data["grant_type"] == "authorization_code":
            digest = hashlib.sha256(data["code_verifier"].encode()).digest()
            assert auth["code_challenge"] == [base64.urlsafe_b64encode(digest).decode().rstrip("=")]
            account = data["code"]
        else:
            account = data["refresh_token"].removeprefix("test-refresh-")
        assert account in ("alice", "bob")
        return httpx.Response(
            200,
            json={
                "access_token": "test-access-" + account,
                "scope": "user-read-playback-state user-modify-playback-state",
                "refresh_token": "test-refresh-" + account,
                "expires_in": 3600,
            },
        )

    mobile_auth._post = grant
    mobile_auth._profile = lambda token: httpx.Response(
        200,
        json={
            "account_id": token.removeprefix("test-access-"),
            "id": "same",
            "display_name": "Mismo nombre",
        },
    )

    def check_button(target, *, plain=False):
        expect(target).to_be_visible()
        bounds, border, fill = target.evaluate("""node => {
            const style = getComputedStyle(node);
            return [node.getBoundingClientRect().toJSON(), style.borderTopWidth, style.backgroundColor];
        }""")
        assert bounds["height"] >= 48 and bounds["width"] >= 48, bounds
        assert bounds["left"] >= 0 and bounds["right"] <= page.viewport_size["width"], bounds
        assert border == "0px", (target, border)
        assert (fill == "rgba(0, 0, 0, 0)") == plain, (target, fill)

    def navigate(label):
        button("Abrir menú").click()
        page.locator("#phone-menu").get_by_role("button", name=label, exact=True).click()
        expect(page.locator("#phone-menu")).to_have_count(0)

    page.goto(HOME)
    expect(button("Archivos locales")).to_be_visible()
    expect(page.get_by_label("Client ID", exact=True)).to_have_count(0)
    expect(page.get_by_label("Clave de sincronización")).to_have_count(0)
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "phone.png")

    expect(page.get_by_text("Spotify sin conectar", exact=True)).to_be_visible()
    navigate("Actualizaciones")
    check_button(button("Buscar actualización"))
    button("Buscar actualización").click()
    expect(page.get_by_text("Tienes la última versión.")).to_be_visible()
    available = 24
    button("Buscar actualización").click()
    expect(button("Descargar actualización")).to_be_visible()
    button("DQueue, inicio").click()
    expect(page.locator("#phone-scroll")).to_have_js_property("scrollTop", 0)
    available = 23

    def deliver(query, cold=False):
        page.evaluate("query=>sessionStorage.setItem('pendingGrant',query)", query)
        if cold:
            page.reload()
        else:
            page.evaluate("window.dispatchEvent(new Event('dqueue-login'))")

    def login(account, invalid=False):
        with page.expect_response("https://accounts.spotify.com/authorize?*") as navigation:
            button("Conectar Spotify").click()
        assert parse_qs(urlsplit(navigation.value.url).query)["state"] == auth["state"]
        expect(page.get_by_text("Esperando a Spotify", exact=True)).to_be_visible()
        if invalid:
            deliver("state=invalid&code=bad")
            expect(page.get_by_text("El inicio de sesión caducó", exact=False)).to_be_visible()
        deliver("state=" + auth["state"][0] + "&code=" + account, account == "bob")
        expect(button("Viaje")).to_be_enabled(timeout=30000)
        expect(page.get_by_text("Spotify conectado", exact=True)).to_have_count(0)
        expect(page.get_by_text("Mismo nombre", exact=False)).to_have_count(0)
        expect(button("Actualizar")).to_have_count(0)
        navigate("Perfil")
        expect(page.get_by_text("Spotify conectado", exact=True)).to_be_visible()
        expect(page.get_by_text("Mismo nombre", exact=False)).to_be_visible()
        expect(
            button(
                "Desactivar propuestas" if account == "alice" and proposed else "Activar propuestas"
            )
        ).to_be_enabled()
        button("Volver").click()
        assert not page.evaluate("window.DQueueVault.takeLogin()")
        assert page.url == HOME

    with page.expect_response(
        lambda r: (
            r.url.endswith("/research") and r.request.method == "POST" and len(gaps_sent) >= 2
        ),
        timeout=80000,
    ):
        scanning = "all"
        login("alice", True)
    assert gaps_sent[0] == gaps_sent[1] and len(gaps_sent[0]) == 3
    assert len({g["key"] for g in gaps_sent[0]}) == 3
    playlist_reads.clear()
    playlist_pages.clear()
    version = "C-v2"
    scanning = "incremental"
    page.evaluate(
        "sessionStorage.setItem('cell','true');window.dispatchEvent(new Event('dqueue-network'))"
    )
    expect(page.get_by_text("Usando la biblioteca local", exact=False)).to_be_visible()
    saved_reads = len(library_reads)
    before_cellular = len(sync_requests)
    page.reload()
    expect(button("Viaje")).to_be_visible(timeout=20000)
    navigate("Sincronización")
    expect(button("Permitir datos móviles")).to_be_visible()
    page.wait_for_function("window.diagnosticsVisible === true")
    for width, height in [(320, 640), (412, 915), (360, 740)]:
        page.set_viewport_size({"width": width, "height": height})
        for label in (
            "Actualizar biblioteca",
            "Actualizar catálogo",
            "Permitir datos móviles",
            "¿Qué se envía?",
        ):
            check_button(button(label), plain=label == "¿Qué se envía?")
        assert page.locator("#phone-scroll").evaluate("n => n.scrollWidth <= n.clientWidth")
    button("¿Qué se envía?").click()
    expect(button("¿Qué se envía?")).to_have_attribute("aria-expanded", "true")
    button("¿Qué se envía?").click()
    button("Actualizar catálogo").focus()
    page.keyboard.press("Shift+Tab")
    expect(button("Actualizar biblioteca")).to_be_focused()
    button("Actualizar catálogo").click()
    expect(page.get_by_text("Esperando Wi-Fi · Se actualizará automáticamente")).to_be_visible()
    button("Actualizar biblioteca").click()
    expect(page.get_by_text("Esperando Wi-Fi · Actualización pendiente")).to_be_visible()
    assert len(library_reads) == saved_reads
    assert len(sync_requests) == before_cellular
    button("Volver").click()
    page.wait_for_function("window.diagnosticsVisible === false")
    with page.expect_response(
        lambda r: r.request.method == "GET" and "C" * 22 + "/items" in r.url and "offset=4" in r.url,
        timeout=60000,
    ):
        page.evaluate(
            "() => { const t=Date.now(); Date.now=()=>t+7*3600000; sessionStorage.removeItem('cell');window.dispatchEvent(new Event('dqueue-network')); }"
        )
    assert playlist_reads and all("C" * 22 in p for p in playlist_reads)
    assert playlist_pages == [(f"/v1/playlists/{'C' * 22}/items", offset) for offset in (0, 2, 4)], playlist_pages
    scanning = "all"
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "connected.png")
    button("Abrir menú").click()
    expect(page.locator("#phone-menu")).to_be_visible()
    page.locator("#close-menu").click(trial=True)
    check_button(button("Cerrar menú"), plain=True)
    expect(
        page.locator("#phone-menu").get_by_role("button", name="Inicio", exact=True)
    ).to_have_attribute("aria-current", "page")
    for label in (
        "Inicio",
        "Perfil",
        "Archivos locales",
        "Sincronización",
        "Medir cobertura",
        "Actualizaciones",
    ):
        check_button(
            page.locator("#phone-menu").get_by_role("button", name=label, exact=True), plain=True
        )
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "drawer.png", animations="disabled")
    assert page.evaluate("window.dqueueBack()")
    expect(page.locator("#phone-menu")).to_have_count(0)
    button("Abrir menú").click()
    page.keyboard.press("Escape")
    expect(page.locator("#phone-menu")).to_have_count(0)
    cdp = page.context.new_cdp_session(page)

    drawer = page.locator("#phone-menu")

    def open_drawer():
        button("Abrir menú").click()
        page.locator("#close-menu").click(trial=True)

    def swipe(points, cancel=False):
        for i, (x, y) in enumerate(points):
            cdp.send(
                "Input.dispatchTouchEvent",
                {"type": "touchMove" if i else "touchStart", "touchPoints": [{"x": x, "y": y}]},
            )
        cdp.send(
            "Input.dispatchTouchEvent",
            {"type": "touchCancel" if cancel else "touchEnd", "touchPoints": []},
        )

    open_drawer()
    page.mouse.click(342, 229)
    expect(drawer).to_have_count(0)
    open_drawer()
    page.touchscreen.tap(342, 350)
    expect(drawer).to_have_count(0)
    open_drawer()
    for points, cancel in [
        ([(220, 160), (198, 161), (175, 162)], False),
        ([(220, 160), (180, 161), (75, 162)], True),
        ([(220, 160), (160, 160), (65, 160), (205, 159)], False),
        ([(80, 160), (120, 160), (240, 160)], False),
        ([(200, 375), (196, 307), (190, 188)], False),
    ]:
        swipe(points, cancel)
        page.locator("#close-menu").click(trial=True)
        expect(drawer).to_be_visible()
        assert abs(drawer.bounding_box()["x"]) < 1
    swipe([(230, 160), (195, 160), (128, 158), (50, 159)])
    expect(drawer).to_have_count(0)
    expect(button("Ver Spotify")).to_be_visible()
    open_drawer()
    button("Cerrar menú").click()
    expect(drawer).to_have_count(0)
    expect(button("Ver Spotify")).to_be_visible()

    def touch(kind, y):
        cdp.send(
            "Input.dispatchTouchEvent",
            {"type": kind, "touchPoints": [{"x": 146, "y": y}] if y else []},
        )

    ready = page.get_by_role("progressbar", name="Soltar para actualizar")
    baseline_reads = len(library_reads)
    for steps in ((180, 205, 255, 280), (180, 225, 300, 340, 240)):
        touch("touchStart", 160)
        for y in steps:
            touch("touchMove", y)
        expect(ready).to_have_count(0)
        touch("touchEnd", 0)
        expect(page.get_by_role("progressbar", name="Progreso de actualización")).to_have_count(0)
    touch("touchStart", 160)
    for y in (180, 215, 260, 310, 345):
        touch("touchMove", y)
    expect(ready).to_be_visible(timeout=3000)
    assert len(library_reads) == baseline_reads
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "pull.png")
    with page.expect_response(lambda r: "/v1/me/playlists?" in r.url and r.request.method == "GET"):
        touch("touchEnd", 0)
    cdp.detach()
    expect(page.get_by_label("Actualizando biblioteca")).to_have_count(0)
    expect(page.get_by_text("Playlists actualizadas.", exact=False)).to_have_count(0)
    button("DQueue, inicio").click()
    expect(button("Ver Spotify")).to_be_visible()
    expect(button("Mis me gusta")).to_be_visible()
    button("Personalizar Viaje").click()
    button("Color Rosa").click()
    button("Figura Corazón").click()
    expect(button("Guardar diseño")).to_be_disabled()
    button("Color Menta").click()
    button("Figura Cumbres").click()
    assert page.locator('[aria-label^="Figura "] canvas').evaluate_all("""nodes => {
        const images=nodes.map(c=>c.toDataURL());
        return images.length===12 && new Set(images).size===12;
    }""")
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "art.png")
    button("Guardar diseño").click()
    expect(button("Guardar diseño")).to_have_count(0)
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "shelf.png")
    navigate("Sincronización")
    expect(page.get_by_text("Biblioteca revisada · 5 únicas", exact=False)).to_be_visible(
        timeout=30000
    )
    button("Permitir datos móviles").click()
    expect(button("Usar solo Wi-Fi")).to_be_visible()
    button("Volver").click()
    before = list(sources_read)
    button("Cambios de Mis me gusta").click()
    expect(page.get_by_text("Cambios recientes", exact=True)).to_be_visible()
    expect(page.get_by_text("Revisión completa del", exact=False)).to_be_visible()
    button("Cerrar").click()
    fail_claim = True
    button("Escuchar Viaje").click()
    expect(page.get_by_text("No se pudo contactar con DQueue.", exact=False)).to_be_visible()
    expect(button("Escuchar Viaje")).to_be_enabled()
    assert not playback
    assert page.evaluate("window.phonePlayback") == []
    fail_claim = False
    playback_error = {"reason": "NO_ACTIVE_DEVICE"}
    button("Escuchar Viaje").click()
    expect(page.get_by_text("Reproducción iniciada en este teléfono.")).to_be_visible()
    assert len(playback) == 1 and playback[0][0] == TRACK and len(playback[0]) == 3
    assert page.evaluate("window.phonePlayback") == [{"clientId": "d" * 32, "uris": playback[0]}]
    playback_error = None
    button("Biblioteca").click()
    button("Reproducir favoritas").click()
    expect(page.get_by_text("Selección enviada", exact=False)).to_be_visible()
    assert len(playback) == 2 and len(playback[1]) == 5
    assert sources_read == before, "Quick play redownloaded a prefetched list"
    assert page.evaluate("window.phonePlayback.length") == 1
    playback_error = {"message": "Not found"}
    button("Reanudar Spotify").click()
    expect(page.get_by_text("Spotify no encontró el recurso solicitado.")).to_be_visible()
    assert playback[-1] is None and page.evaluate("window.phonePlayback.length") == 1
    playback_error = {"message": "Player command failed: No active device found"}
    for status, message in (
        ("install", "Instala Spotify en este teléfono"),
        ("partial", "La primera pista se inició"),
        ("ok", "Reproducción iniciada en este teléfono."),
    ):
        page.evaluate("status=>window.phonePlaybackResult=status", status)
        button("Reanudar Spotify").click()
        expect(page.get_by_text(message, exact=False)).to_be_visible()
    assert page.evaluate("window.phonePlayback.slice(1).map(p=>p.uris)") == [playback[1]] * 3
    playback_error = None
    print("Two quick plays, no new track pages", flush=True)
    playback.clear()
    button("Biblioteca").click()
    page.reload()
    button("Retomar cola").click()
    expect(button("Reproducir Sin datos")).to_be_visible(timeout=60000)
    assert not playback and sources_read == before
    button("Biblioteca").click()

    def check_art(name, color, shape):
        button("Personalizar " + name).click()
        expect(button("Color " + color)).to_have_attribute("aria-pressed", "true")
        expect(button("Figura " + shape)).to_have_attribute("aria-pressed", "true")
        button("Cerrar").click()

    check_art("Viaje", "Menta", "Cumbres")
    navigate("Sincronización")
    assert page.evaluate("window.dqueueBack()")
    expect(button("Ver Spotify")).to_be_visible()
    scanning = "art"
    navigate("Sincronización")
    with page.expect_response(lambda r: "/v1/me/playlists?" in r.url and r.request.method == "GET"):
        button("Actualizar biblioteca").click()
    expect(page.get_by_text("Biblioteca revisada · 5 únicas", exact=False)).to_be_visible(
        timeout=30000
    )
    expect(button("Abrir menú")).to_be_enabled()
    button("Volver").click()
    check_art("Nueva", "Naranja", "Órbita")
    check_art("Viaje", "Menta", "Cumbres")
    check_art("Mis me gusta", "Rosa", "Corazón")
    button("Ver Spotify").click()
    assert page.locator("#phone-scroll canvas").evaluate_all("""nodes =>
        nodes.length===4 && new Set(nodes.map(c=>c.toDataURL())).size===4
    """)
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "lists.png")
    page.get_by_label("Buscar una playlist").fill("favoritas")
    expect(button("Viaje")).to_have_count(0)
    expect(button("Mis me gusta")).to_be_visible()
    button("Personalizar Mis me gusta").click()
    button("Color Lila").click()
    button("Figura Flor").click()
    button("Guardar diseño").click()
    expect(button("Guardar diseño")).to_have_count(0)
    button("Mis me gusta").click()
    expect(button("Reproducir Sin datos")).to_be_visible()
    button("Biblioteca").click()
    scanning = "all"
    navigate("Medir cobertura")
    expect(page.get_by_text("Última medición guardada", exact=False)).to_be_visible()
    button("Iniciar medición").click()
    expect(page.get_by_text("Lectura completa")).to_be_visible(timeout=60000)
    expect(page.get_by_text("5 canciones únicas")).to_be_visible()
    expect(page.get_by_text("5 repeticiones · 1 sin ISRC válido")).to_be_visible()
    expect(page.get_by_text("Con ánimo · 2 de 5 · 40 %")).to_be_visible()
    expect(page.get_by_text("Con datos acústicos · 3 de 5 · 60 %")).to_be_visible()
    expect(page.get_by_text("3 entradas excluidas", exact=False)).to_be_visible()
    expect(page.get_by_text("2 únicas · 1 con acústica · 1 con ánimo")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "coverage.png")
    button("Sin acústica · 2").click()
    expect(page.get_by_text("0 para revisar")).to_be_visible()
    button("Todas").click()
    expect(page.get_by_text("2 para revisar")).to_be_visible()
    expect(page.get_by_text("ZZZZZ9999999 · Hoy")).to_be_visible()
    button("Sin ánimo · 3").click()
    expect(page.get_by_text("AAA201704195 · 3 de 3 medidas")).to_be_visible()
    page.evaluate("() => { const now = Date.now(); Date.now = () => now + 8*86400000; }")
    scanning = "denied"
    button("Volver a medir").click()
    expect(page.get_by_text("Lectura parcial")).to_be_visible()
    expect(page.get_by_text("Sin permiso", exact=True)).to_be_visible()
    button("Sin acústica · 2").click()
    button("7 días").click()
    expect(page.get_by_text("2 para revisar")).to_be_visible()
    button("30 días").click()
    expect(page.get_by_text("0 para revisar")).to_be_visible()
    scanning = "limited"
    button("Volver a medir").click()
    expect(page.get_by_text("Spotify limitó", exact=False)).to_be_visible()
    assert retries == [2]
    assert len(gaps_sent) == 2, ("Repeated scans resubmitted confirmed recordings", gaps_sent[2:4])
    scanning = "large"
    button("Volver a medir").click()
    expect(page.get_by_text("10005 canciones únicas")).to_be_visible(timeout=40000)
    expect(page.get_by_text("Lectura completa")).to_be_visible()
    expect(page.get_by_text("10001 únicas · 0 con acústica · 0 con ánimo")).to_be_visible()
    button("Sin acústica · 10002").click()
    button("Todas").click()
    button("Siguiente").click()
    expect(page.get_by_text("11–20 de 10002")).to_be_visible()
    button("Volver a medir").click()
    button("Cancelar lectura").click()
    expect(page.get_by_text("Lectura cancelada.")).to_be_visible()
    assert not calls and not playback
    assert sum(e["kind"] == "play" and e.get("outcome") == "sent" for e in decisions) == 2
    assert {e["outcome"] for e in decisions if e["kind"] == "resume" and e.get("phase") == "result"} == {
        "failed", "sent", "partial"
    }
    intents = {e['attempt'] for e in decisions if e.get('phase') == 'intent'}
    assert any(e.get('phase') == 'result' and e.get('outcome') == 'failed'
               and e['attempt'] in intents for e in decisions)
    scanning = ""
    button("Iniciar medición").click()
    expect(page.get_by_text("Lectura completa")).to_be_visible(timeout=60000)
    button("Volver").click()
    assert not proposed
    navigate("Perfil")
    with page.expect_response(
        lambda r: r.url.endswith("/research") and bool(proposed), timeout=60000
    ):
        button("Activar propuestas").click()
    expect(button("Desactivar propuestas")).to_be_enabled()
    check_button(button("Desactivar propuestas"))
    assert not page.evaluate("window.diagnosticsVisible")
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "profile.png")
    button("Volver").click()
    button("Ver Spotify").click()
    button("Viaje").click()
    expect(page.get_by_text("2 con etiquetas · 1 por clasificar")).to_be_visible(timeout=20000)
    expect(button("Reproducir Fiesta")).to_contain_text("Fiesta")
    expect(button("Reproducir Pausa")).to_contain_text("Relajada")
    expect(button("Reproducir Inicio")).to_contain_text("Datos acústicos")
    button("Ver pendientes de clasificación").click()
    expect(button("Reproducir Fiesta")).to_have_count(0)
    expect(button("Reproducir Inicio")).to_be_visible()
    button("Ver todas las pistas").click()
    button("Reproducir Inicio").click()
    expect(page.get_by_text("Selección enviada", exact=False)).to_be_visible()
    assert sorted(playback[0]) == sorted([TRACK, TRACK[:-1] + "Z", TRACK[:-1] + "Q"]) and not calls
    live = {"device": {"id": "phone"}, "progress_ms": 24000, "is_playing": True,
            "item": {"uri": TRACK, "type": "track", "duration_ms": 180000}}
    button("Más calma").click()
    button("Reproducir en Spotify").click()
    expect(button("Más energía")).to_be_enabled()
    assert playback[-1][1] == TRACK[:-1] + "Q"
    button("Más energía").click()
    expect(button("Reproducir en Spotify")).to_be_enabled()
    assert replacements and replacements[-1]["uris"][:2] == [TRACK, TRACK[:-1] + "Z"]
    assert 24000 <= replacements[-1]["position_ms"] < 27000
    live = None
    button("Reproducir en Spotify").click()
    expect(button("Más calma")).to_be_enabled()
    assert playback[-1][1] == TRACK[:-1] + "Z"
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "playlist.png")
    button("Pausar Spotify").click()
    expect(page.get_by_text("Orden enviada a Spotify", exact=False)).to_be_visible()
    button("Biblioteca").click()
    button("Canciones que te gustan").click()
    expect(page.get_by_text("2 con etiquetas · 3 por clasificar")).to_be_visible()
    expect(button("Reproducir Sin código")).to_contain_text("Sin ISRC")
    expect(button("Reproducir Sin datos")).to_contain_text("Sin coincidencia")
    button("Reproducir Sin datos").click()
    expect(page.get_by_text("Selección enviada", exact=False)).to_be_visible()
    assert playback[-1][0] == TRACK[:-1] + "X" and len(playback[-1]) == 5
    button("Más calma").click()
    button("Biblioteca").click()
    button("Ver Spotify").click()
    button("Volver").click()
    assert not calls and len(playback) == 4
    from dqueue.mobile_research import operate

    navigate("Sincronización")
    expect(page.get_by_text("Catálogo al día · revisión 0")).to_be_visible(timeout=60000)
    folder = Path(os.environ["DQUEUE_DB"]).parent
    profile = "shared"
    expect(page.get_by_text("Catálogo común", exact=True)).to_be_visible()
    expect(page.get_by_text("Recibidas para revisión · 1 / Por enviar · 0")).to_be_visible()
    with page.expect_response(lambda r: r.url.endswith("/research") and r.request.method == "POST"):
        button("Actualizar catálogo").click()
    expect(page.get_by_text("Última consulta ·", exact=False)).to_be_visible()
    expect(page.get_by_text("Catálogo al día · revisión 0")).to_be_visible(timeout=30000)
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "sync.png")
    assert len(list(folder.glob("spotify-*.sqlite3"))) == 1
    assert any(
        t["complete"]
        and t["total"] == 5
        and t["labels"] == 2
        and t["acoustic"] == 3
        and t["duplicates"] == 5
        for t in totals
    )
    case = operate(folder, profile, "pending", {})
    key = hashlib.sha256((case["namespace"] + "|ZZZZZ9999999").encode()).hexdigest()
    assert proposed == [key]
    assert operate(folder, profile, "proposals", {}) == [
        {
            "ref": key[:12],
            "isrc": "ZZZZZ9999999",
            "duration_ms": 213000,
            "status": "pending",
            "source": None,
        }
    ]
    assert sum(item["key"] == key for item in case["items"]) == 1 and len(case["items"]) >= 10004
    assert gaps_sent[0] == gaps_sent[1]
    operate(
        folder,
        profile,
        "save",
        {
            "ref": key[:12],
            "previous": 0,
            "method": "documented",
            "source": "Independent fixture",
            "values": {
                "tags": ["happy", "nostalgia"],
                "valence": 0.8,
                "arousal": 0.6,
                "scores": {"happy": 0.85, "nostalgia": 0.7},
                "tempo": 137,
                "ab_loudness": 0,
                "onset_rate": 2,
            },
        },
    )
    assert streams
    streams[-1].fulfill(
        status=200,
        content_type="text/event-stream",
        body="data: refresh\n\n",
        headers=cors,
    )
    expect(page.get_by_text("Catálogo al día · revisión 1")).to_be_visible()
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "research.png")
    button("Volver").click()
    button("Volver").click()
    expect(button("Reproducir Sin datos")).to_contain_text("Alegre · nostalgia")
    assert len(playback) == 4
    button("Similares").click()
    expect(page.get_by_text("Valencia 80 · Activación 60")).to_be_visible()
    check_button(button("Cerrar"), plain=True)
    check_button(button("Cómo me hace sentir"))
    page.context.set_offline(True)
    button("Cómo me hace sentir").click()
    page.set_viewport_size({"width": 320, "height": 640})
    for label in ("Valencia 1", "Valencia 5", "Activación 5"):
        check_button(button(label))
    page.set_viewport_size({"width": 360, "height": 740})
    button("Valencia 1").click()
    expect(button("Valencia 1")).to_have_attribute("aria-pressed", "true")
    button("Activación 5").click()
    button("Tristeza").click()
    button("Guardar sensación").click()
    expect(page.get_by_text("Valencia 40 · Activación 80")).to_be_visible()
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "feeling.png")
    assert not ratings
    with page.expect_response(
        lambda r: r.url.endswith("/feelings") and len(ratings) >= 2, timeout=25000
    ):
        page.context.set_offline(False)
    assert ratings[0] == ratings[1] and ratings[0][0]["key"] != key
    expect(page.get_by_text("Valencia 40 · Activación 80")).to_be_visible()
    assert len(playback) == 4
    button("Cerrar").click()
    live = {"device": {"id": "phone"}, "progress_ms": 5000, "is_playing": True,
            "item": {"uri": playback[-1][0], "type": "track", "duration_ms": 180000}}
    button("Siguiente en DQueue").click()
    expect(button("Similares")).to_be_enabled()
    assert len(playback) == 5
    live["item"]["uri"] = playback[-1][0]
    live["progress_ms"] = 175000
    button("Similares").click()
    button("No encajó · Cambiar").click()
    expect(button("Mi sesión")).to_be_enabled()
    assert len(playback) == 6
    live = None
    button("Mi sesión").click()
    button("Satisfacción 2").click()
    button("Esfuerzo 4").click()
    with page.expect_response(
        lambda r: r.url.endswith("/events") and any(e["kind"] == "review" for e in decisions)
    ):
        button("Guardar valoración").click()
    expect(page.get_by_text("Valoración de la pasada guardada.", exact=True)).to_be_visible()
    assert any(e["kind"] == "skip" and e.get("rating") == "dislike" and
               e.get("previous") != e.get("current") for e in decisions)
    samples = [(e.get("position_ms"), e.get("duration_ms")) for e in decisions
               if e["kind"] == "skip" and e.get("phase") == "result"]
    assert samples[-2:] == [(5000, 180000), (175000, 180000)], samples
    assert any(e["kind"] == "review" and e["satisfaction"] == 2 and e["effort"] == 4
               for e in decisions)
    page.reload()
    button("Canciones que te gustan").click()
    expect(button("Reproducir Sin datos")).to_contain_text("Alegre · nostalgia", timeout=60000)
    # Establish an acknowledged boundary before isolating the offline local batch.
    # A slow browser can otherwise carry this last Android selection into the batch.
    with page.expect_response(
        lambda r: r.url.endswith("/events") and r.request.method == "POST"
        and any(e["kind"] == "play" and e["surface"] == "android" and e.get("phase")=="result"
                for e in r.request.post_data_json["events"])
    ) as sent:
        button("Reproducir Sin datos").click()
    assert sent.value.status == 200
    button("Similares").click()
    expect(page.get_by_text("Valencia 40 · Activación 80")).to_be_visible()
    button("Cerrar").click()
    button("Biblioteca").click()
    navigate("Medir cobertura")
    button("Iniciar medición").click()
    expect(page.get_by_text("Con ánimo · 3 de 5 · 60 %")).to_be_visible()
    expect(page.get_by_text("Con datos acústicos · 4 de 5 · 80 %")).to_be_visible()
    button("Volver").click()
    storage = json.dumps(page.evaluate("Object.entries(localStorage)"))
    assert all(item not in storage for item in ("test-refresh", "test-access", "Viaje", TRACK))
    page.context.set_offline(True)
    navigate("Perfil")
    expect(page.get_by_text("Sin conexión · Cuenta guardada")).to_be_visible()
    navigate("Archivos locales")
    files = []
    for title, seconds in (("Local", 1), ("Dos", 30), ("Tres", 30)):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as stream:
            stream.setparams((1, 2, 8000, 0, "NONE", ""))
            stream.writeframes(bytes(16000 * seconds))
        files.append({"name": title + ".wav", "mimeType": "audio/wav", "buffer": buffer.getvalue()})
    with page.expect_file_chooser() as picker:
        button("Elegir archivos").click()
    picker.value.set_files(files)
    button("Añadir Tres a la cola").click()
    button("Reproducir Local").click()
    expect(button("Reproducir Local")).to_contain_text("Ya pasó")
    expect(button("Añadir Tres a la cola")).to_be_disabled()
    button("Similares").click()
    button("Intensa").click()
    expect(page.get_by_text("Etiqueta personal guardada", exact=False)).to_be_visible()
    button("Cerrar").click()
    button("Mi sesión").click()
    check_button(button("Satisfacción 5"))
    button("Satisfacción 5").click()
    button("Esfuerzo 1").click()
    button("Guardar valoración").click()
    expect(page.get_by_text("Valoración de la pasada guardada.", exact=True)).to_be_visible()
    page.reload()
    navigate("Perfil")
    expect(page.get_by_text("Sin conexión · Cuenta guardada")).to_be_visible()
    navigate("Archivos locales")
    check_button(button("Quitar copias"))
    button("Quitar copias").click()
    check_button(button("Confirmar borrado"))
    button("Cancelar").click()
    expect(button("Confirmar borrado")).to_have_count(0)
    if os.getenv("DQUEUE_SHOTS"):
        page.screenshot(path=Path(os.environ["DQUEUE_SHOTS"]) / "files.png")
    button("Continuar").click()
    expect(button("Reproducir Local")).to_contain_text("Ya pasó")
    button("Reproducir").first.click()
    expect(button("Pausar").first).to_be_visible()
    # Poll directly without eval inside the APK's restricted script context.
    assert page.evaluate("""async () => {
        const until = performance.now() + 15000;
        while (performance.now() < until) {
            if (window.localPlayer?.playing && window.dqueueMedia) return true;
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        return false;
    }""")
    page.evaluate("window.dqueueMedia('pause',0)")
    expect(button("Reproducir").first).to_be_visible()
    button("Biblioteca").click()
    navigate("Sincronización")
    expect(page.get_by_text("7 eventos pendientes")).to_be_visible()
    assert not calls

    page.add_init_script("const nowDQ = Date.now; Date.now = () => nowDQ()+10*86400000;")
    button("Volver").click()
    navigate("Perfil")
    button("Cerrar sesión").click()
    expect(button("Conectar Spotify")).to_be_visible()
    page.context.set_offline(False)
    before_bob = len(gaps_sent)
    scanning = "all"
    login("bob")
    check_art("Viaje", "Naranja", "Órbita")
    check_art("Mis me gusta", "Rosa", "Corazón")
    navigate("Sincronización")
    expect(button("Permitir datos móviles")).to_be_visible()
    expect(page.get_by_text("Catálogo al día · revisión 1")).to_be_visible(timeout=60000)
    button("Volver").click()
    navigate("Medir cobertura")
    button("Iniciar medición").click()
    expect(page.get_by_text("Lectura completa")).to_be_visible(timeout=60000)
    button("Sin acústica · 1").click()
    expect(page.get_by_text("0 para revisar")).to_be_visible()
    scanning = ""
    button("Volver").click()
    navigate("Archivos locales")
    expect(button("Elegir archivos")).to_be_visible()
    expect(button("Continuar")).to_have_count(0)
    button("Volver").click()
    button("Canciones que te gustan").click()
    expect(button("Reproducir Sin datos")).to_contain_text("Alegre · nostalgia")
    button("Reproducir Sin datos").click()
    button("Similares").click()
    expect(page.get_by_text("Valencia 80 · Activación 60")).to_be_visible()
    expect(page.get_by_text("Mi interpretación", exact=False)).to_have_count(0)
    button("Cerrar").click()
    assert len(gaps_sent) > before_bob
    assert len(operate(folder, "shared", "pending", {})["items"]) == len(case["items"]) - 1
    button("Biblioteca").click()
    navigate("Sincronización")
    expect(page.get_by_text("0 eventos pendientes")).to_be_visible()
    navigate("Archivos locales")
    with page.expect_file_chooser() as picker:
        button("Elegir archivos").click()
    picker.value.set_files([{**files[1], "name": "Segunda.wav"}])
    expect(button("Reproducir Segunda")).to_be_visible()
    expect(button("Reproducir Local")).to_have_count(0)
    assert not calls
    button("Biblioteca").click()
    navigate("Perfil")
    button("Cerrar sesión").click()
    expect(button("Conectar Spotify")).to_be_visible()
    login("alice")
    check_art("Viaje", "Menta", "Cumbres")
    check_art("Mis me gusta", "Lila", "Flor")
    navigate("Sincronización")
    expect(button("Usar solo Wi-Fi")).to_be_visible()
    button("Usar solo Wi-Fi").click()
    navigate("Perfil")
    button("Desactivar propuestas").click()
    expect(button("Activar propuestas")).to_be_enabled()
    assert proposed == [key]
    button("Volver").click()
    button("Canciones que te gustan").click()
    expect(button("Reproducir Sin datos")).to_be_visible(timeout=60000)
    button("Reproducir Sin datos").click()
    button("Similares").click()
    expect(page.get_by_text("Valencia 40 · Activación 80")).to_be_visible()
    button("Restablecer esta canción").click()
    # The displayed count can still be zero until phoneStore's next flush.
    # Confirm the last Android action before testing a single offline local edit.
    with page.expect_response(
        lambda r: r.url.endswith("/events") and r.request.method == "POST"
        and any(e["surface"] == "android" and e["kind"] == "reset_feeling"
                for e in r.request.post_data_json["events"])
    ) as reset:
        button("Borrar mis respuestas").click()
    assert reset.value.status == 200
    assert reset.value.json()["accepted"] == [
        e["id"] for e in reset.value.request.post_data_json["events"]
    ]
    expect(page.get_by_text("Mi interpretación", exact=False)).to_have_count(0)
    button("Cerrar").click()
    navigate("Archivos locales")
    button("Continuar").click()
    expect(button("Reproducir Local")).to_be_visible()
    expect(button("Reproducir Segunda")).to_have_count(0)
    button("Biblioteca").click()
    navigate("Sincronización")
    expect(page.get_by_text("0 eventos pendientes")).to_be_visible(timeout=13000)
    assert len(calls) == 2 and calls[0] == calls[1]
    assert {e["kind"] for e in calls[0]} == {
        "play", "queue", "finish", "label", "review", "pause", "resume"
    }
    page.context.set_offline(True)
    navigate("Archivos locales")
    button("Continuar").click()
    button("Más calma").click()
    button("Biblioteca").click()
    navigate("Sincronización")
    expect(page.get_by_text("1 evento pendiente")).to_be_visible()
    page.context.set_offline(False)
    expect(page.get_by_text("0 eventos pendientes")).to_be_visible()
    assert len(calls) == 3 and calls[-1][0]["kind"] == "direction"
    assert not errors, errors
    page.close()
    print(
        "APK: cold/warm OAuth return, version, drawer, profile, pull threshold and cancellation, home/back, mood baseline, private posterior, SSE, automatic shared research, private sessions, revision after reload, coverage (10k+, retries, partial, cancel), PKCE, same-device A/B/A, offline library, automatic sync, lost ACK and reconnect OK"
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(APK) as apk, sync_playwright() as pw:
        os.environ["DQUEUE_DB"] = str(Path(tmp) / "test.sqlite3")
        pepper = Path(tmp) / "pepper"
        pepper.write_bytes(os.urandom(32))
        os.environ["DQUEUE_MOBILE_PEPPER_FILE"] = str(pepper)
        os.environ["DQUEUE_MOBILE_CLIENT_ID"] = "d" * 32
        from dqueue.mobile import create_app

        chromium = pw.chromium.launch(channel=os.getenv("DQUEUE_BROWSER", "chrome"))
        check(chromium, TestClient(create_app()), apk)
        chromium.close()
        databases = list(Path(tmp).glob("spotify-*.sqlite3"))
        assert len(databases) == 2
        import sqlite3
        from contextlib import closing

        counts = []
        for database in databases:
            with closing(sqlite3.connect(database)) as db:
                if db.execute("select 1 from sqlite_master where name='mobile_events'").fetchone():
                    counts.append(dict(db.execute(
                        "select json_extract(payload,'$.surface'),count(*) from mobile_events "
                        "where coalesce(json_extract(payload,'$.phase'),'')!='result' group by 1"
                    )))
        assert sorted(row.get("local", 0) for row in counts) == [0, 8]
        assert min(row.get("android", 0) for row in counts) == 1
