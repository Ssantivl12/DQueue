"""Exercise the exported web app and real API on loopback using disposable silent audio."""

import os
import socket
import time
import wave
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

import uvicorn
from playwright.sync_api import expect, sync_playwright


def check(browser, base: str, width: int) -> None:
    page = browser.new_page(viewport={"width": width, "height": 800})
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.set_default_timeout(10000)

    def button(label):
        return page.get_by_role("button", name=label, exact=True)

    page.goto(base)
    button("Música local").click()
    button("Abrir archivos").click()
    button("Reproducir Inicio").click()
    expect(button("Reproducir Inicio")).to_contain_text("Ya pasó")
    expect(button("Añadir Segunda a la cola")).to_be_disabled()
    expect(button("Reproducir Segunda")).to_be_enabled()
    button("Más calma").click()
    expect(page.get_by_text("No quedan pistas automáticas", exact=False)).to_be_visible()
    button("Siguiente").click()
    expect(button("Reproducir Segunda")).to_contain_text("Ya pasó")
    expect(button("Añadir Tercera a la cola")).to_be_disabled()
    expect(button("Reproducir Tercera")).to_be_enabled()
    button("Mi sesión").click()
    button("Satisfacción 4").click()
    button("Esfuerzo 2").click()
    page.get_by_label("Correcciones", exact=True).fill("1")
    button("Guardar valoración").click()
    expect(page.get_by_text("Valoración de la pasada guardada.")).to_be_visible()
    page.reload()
    button("Mi sesión").click()
    expect(page.get_by_text("5 correcciones por 10", exact=False)).to_be_visible()
    expect(page.get_by_label("Correcciones", exact=True)).to_have_value("1")
    button("Cerrar").click()
    button("Siguiente").click()
    button("Otra pasada").first.click()
    button("Mi sesión").click()
    expect(page.get_by_text("Mi sesión · Pasada 2")).to_be_visible()
    expect(page.get_by_text("Pasada 1 · Satisfacción 4/5", exact=False)).to_be_visible()
    assert not errors, errors
    page.close()
    print(f"Web {width}px OK")


def main():
    with TemporaryDirectory() as tmp, socket.socket() as sock:
        root = Path(tmp)
        os.environ["DQUEUE_DB"] = str(root / "test.sqlite3")
        os.environ["DQUEUE_MUSIC_DIR"] = tmp
        os.environ["DQUEUE_CATALOG"] = str(root / "empty")
        os.environ.pop("DQUEUE_SPOTIFY_CLIENT_ID", None)
        for name, seconds in [("Inicio", 1), ("Segunda", 30), ("Tercera", 30)]:
            with wave.open(str(root / f"{name}.wav"), "wb") as audio:
                audio.setparams((1, 2, 8000, 0, "NONE", ""))
                audio.writeframes(bytes(16000 * seconds))
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(uvicorn.Config("dqueue.main:app", log_level="warning"))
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
                for width in (1280, 375):
                    check(browser, f"http://127.0.0.1:{sock.getsockname()[1]}", width)
                browser.close()
        finally:
            server.should_exit = True
            thread.join(timeout=10)


if __name__ == "__main__":
    main()
