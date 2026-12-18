"""Export the SpareSetu OpenAPI schema to docs/openapi.json.

Imports the module-level ASGI app from backend/src/api.py and writes the
schema produced by FastAPI's app.openapi(). Run from anywhere:

    python scripts/export_openapi.py

Owned by the docs agent. Does not start a server or touch the store.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OUTPUT = REPO_ROOT / "docs" / "openapi.json"


def main() -> int:
    # Make `backend` importable as a package (api.py uses relative imports).
    if str(REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(REPO_ROOT))

    from backend.src.api import app  # SpareSetuASGI; attribute access falls through to FastAPI

    schema = app.openapi()

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    with OUTPUT.open("w", encoding="utf-8", newline="\n") as fh:
        json.dump(schema, fh, indent=2, ensure_ascii=False)
        fh.write("\n")

    paths = schema.get("paths", {})
    operations = sum(len(v) for v in paths.values())
    print(f"Wrote {OUTPUT} ({len(paths)} paths, {operations} operations, "
          f"openapi {schema.get('openapi')})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
