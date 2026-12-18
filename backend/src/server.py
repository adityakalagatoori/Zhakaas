"""Local development server for SpareSetu.

Run from the project root:  python -m backend.src.server
Listens on http://127.0.0.1:8000 (API under /api/v1).
"""

from __future__ import annotations

import logging

import uvicorn

from .api import app

HOST = "127.0.0.1"
PORT = 8000


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    uvicorn.run(app, host=HOST, port=PORT, log_level="info")


if __name__ == "__main__":
    main()
