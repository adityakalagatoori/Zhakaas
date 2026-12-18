"""Local development server for SpareSetu.

Run from the project root:  python -m backend.src.server
Listens on http://127.0.0.1:8000. The API lives under /api/v1; the static site in web/ is served
from the same origin, so the pages call the live API and never need a CORS or base-URL setting.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path

import uvicorn
from starlette.exceptions import HTTPException
from starlette.responses import PlainTextResponse
from starlette.staticfiles import StaticFiles

from .api import app as api_app

HOST = "127.0.0.1"
PORT = int(os.environ.get("SPARESETU_PORT", "8000"))
WEB_DIR = Path(__file__).resolve().parents[2] / "web"


def build_app():
    """ASGI app: /api/* goes to the SpareSetu API, everything else to the static web/ folder."""
    static = StaticFiles(directory=str(WEB_DIR), html=True)

    async def asgi(scope, receive, send):
        if scope["type"] == "http" and not scope["path"].startswith("/api/"):
            try:
                await static(scope, receive, send)
            except HTTPException as exc:  # missing file: a clean 404, not an unhandled 500
                await PlainTextResponse(str(exc.detail), status_code=exc.status_code)(scope, receive, send)
            return
        await api_app(scope, receive, send)

    return asgi


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run(build_app(), host=HOST, port=PORT, log_level="info")


if __name__ == "__main__":
    main()
