"""Start the private desktop player and open it in the default browser."""

import argparse
import os
import re
import socket
import webbrowser

import httpx
import uvicorn

HOST = "127.0.0.1"
PORT = 8000
URL = f"http://{HOST}:{PORT}/"


def configure_spotify() -> None:
    if "DQUEUE_SPOTIFY_CLIENT_ID" in os.environ:
        return
    try:
        response = httpx.get("https://dqueue.salguerosantiago.dev/api/mobile/config", timeout=4)
        response.raise_for_status()
        client_id = response.json()["client_id"]
        if isinstance(client_id, str) and re.fullmatch("[a-zA-Z0-9]{32}", client_id):
            os.environ["DQUEUE_SPOTIFY_CLIENT_ID"] = client_id
            return
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        pass
    print("No se pudo obtener la configuración de Spotify. Revisa la conexión y reinicia DQueue.")


def running() -> bool:
    try:
        response = httpx.get(URL + "openapi.json", timeout=2, trust_env=False)
        return response.json()["info"]["title"] == "DQueue Web"
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return False


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    with socket.socket() as sock:
        try:
            sock.bind((HOST, PORT))
        except OSError:
            if not running():
                raise SystemExit(f"No se pudo iniciar DQueue en {URL}. Comprueba el puerto {PORT}.")
            if not args.no_browser:
                webbrowser.open(URL)
            return

        configure_spotify()
        from dqueue.web import create_app

        app = create_app()
        print(f"DQueue en {URL}  |  Pulsa Ctrl+C para detener el servidor.")
        sock.listen()
        if not args.no_browser:
            webbrowser.open(URL)
        server = uvicorn.Server(uvicorn.Config(app, access_log=False))
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
