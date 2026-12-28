"""Single-user Spotify web player, separate from the private desktop API."""

from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from .spotify import spotify_router

CLIENT = Path(__file__).resolve().parents[1] / "client"


def create_app() -> FastAPI:
    app = FastAPI(title="DQueue Web", docs_url=None, redoc_url=None)
    app.include_router(spotify_router())

    @app.exception_handler(HTTPException)
    async def login_error(request: Request, error: HTTPException):
        if request.url.path == "/api/spotify/callback":
            return RedirectResponse("/?login=failed", 303)
        return await http_exception_handler(request, error)

    @app.exception_handler(httpx.RequestError)
    async def network_error(request: Request, error: httpx.RequestError):
        if request.url.path == "/api/spotify/callback":
            return RedirectResponse("/?login=failed", 303)
        return JSONResponse({"detail": "Spotify no responde. Inténtalo de nuevo."}, status_code=502)

    @app.get("/catalog.bin")
    def catalog():
        path = CLIENT / "apk" / "out" / "catalog-va.bin"
        if not path.is_file():
            raise HTTPException(404, "Catálogo no disponible.")
        return FileResponse(path, media_type="application/octet-stream")

    app.mount("/", StaticFiles(directory=CLIENT / "dist", html=True))
    return app
