"""Release checks for SpareSetu (read-only; no source file is modified).

Checks:
  1. every feature router under backend/src/features is mounted by backend/src/api.py and its
     /api/v1/features/... prefix is served by the imported app;
  2. every collection named in a literal store.put(...) / store.list(...) call under backend/src
     is in store.COLLECTIONS;
  3. every HTML fragment the frontend router references (web/js/router.js) exists under web/;
  4. scripts/validate_data.py exits 0.
"""

from __future__ import annotations

import importlib
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

BACKEND_SRC = ROOT / "backend" / "src"
FEATURES_DIR = BACKEND_SRC / "features"
API_FILE = BACKEND_SRC / "api.py"
ROUTER_JS = ROOT / "web" / "js" / "router.js"
WEB = ROOT / "web"
VALIDATOR = ROOT / "scripts" / "validate_data.py"

FEATURES_PREFIX = "/api/v1/features"

_STORE_CALL_RE = re.compile(r"""\bstore(?:_mod)?\.(?:put|list)\(\s*["']([^"']+)["']""")
_FRAGMENT_RE = re.compile(r"""fragment:\s*["']([^"']+\.html)["']""")


def _feature_module_names() -> list[str]:
    return sorted(
        p.stem for p in FEATURES_DIR.glob("*.py")
        if p.name != "__init__.py" and "router = APIRouter(" in p.read_text(encoding="utf-8")
    )


@pytest.fixture(scope="module")
def app_module():
    return importlib.import_module("backend.src.api")


@pytest.fixture(scope="module")
def app_paths(app_module) -> list[str]:
    # Included routers are wrapped (not plain APIRoute objects), so read the served paths
    # from the app's OpenAPI schema, which lists every route mounted on the app.
    return list(app_module.app.openapi()["paths"].keys())


# ----------------------------------------------------------------- 1. feature routers

def test_feature_routers_discovered():
    names = _feature_module_names()
    assert len(names) >= 10, f"expected at least 10 feature routers, found {names}"


@pytest.mark.parametrize("name", _feature_module_names())
def test_feature_router_mounted_in_api(name: str):
    api_src = API_FILE.read_text(encoding="utf-8")
    mount_block = re.search(r"from \.features import \(([^)]*)\)", api_src)
    loop_block = re.search(r"for _feature in \(([^)]*)\)", api_src)
    assert mount_block and loop_block, "feature import/mount block not found in api.py"
    assert re.search(rf"\b{name}\b", mount_block.group(1)), f"{name} not imported in api.py"
    assert re.search(rf"\b{name}\b", loop_block.group(1)), f"{name} not included in api.py"
    assert "app.include_router(_feature.router)" in api_src


@pytest.mark.parametrize("name", _feature_module_names())
def test_feature_prefix_served_by_app(name: str, app_module, app_paths):
    module = importlib.import_module(f"backend.src.features.{name}")
    prefix = module.router.prefix
    assert prefix.startswith(FEATURES_PREFIX), f"{name} prefix {prefix!r} is outside {FEATURES_PREFIX}"
    served = [p for p in app_paths if p.startswith(prefix)]
    assert served, f"no route under {prefix!r} is served by the app"


# ----------------------------------------------------------------- 2. store collections

def _store_collections_used() -> dict[str, list[str]]:
    used: dict[str, list[str]] = {}
    for path in sorted(BACKEND_SRC.rglob("*.py")):
        for line in path.read_text(encoding="utf-8").splitlines():
            # Negative self-tests in store.py deliberately use unknown names inside expect_raises.
            if "expect_raises(" in line:
                continue
            for match in _STORE_CALL_RE.finditer(line):
                used.setdefault(match.group(1), []).append(str(path.relative_to(ROOT)))
    return used


def test_store_calls_found():
    used = _store_collections_used()
    assert used, "no literal store.put/store.list calls found; the scan pattern is broken"


def test_every_store_collection_is_registered(app_module):
    from backend.src import store as store_mod

    used = _store_collections_used()
    missing = {c: files for c, files in used.items() if c not in store_mod.COLLECTIONS}
    assert not missing, f"collections used but not in store.COLLECTIONS: {missing}"


def test_pool_collections_registered():
    from backend.src import store as store_mod
    from backend.src.features import mutual_aid

    missing = [c for c in mutual_aid.POOL_COLLECTIONS if c not in store_mod.COLLECTIONS]
    assert not missing, f"mutual_aid collections missing from store.COLLECTIONS: {missing}"


# ----------------------------------------------------------------- 3. web pages

def _router_fragments() -> list[str]:
    return sorted(set(_FRAGMENT_RE.findall(ROUTER_JS.read_text(encoding="utf-8"))))


def test_router_fragments_discovered():
    assert _router_fragments(), "no HTML fragments found in web/js/router.js"


@pytest.mark.parametrize("fragment", _router_fragments() or ["<none>"])
def test_router_html_page_exists(fragment: str):
    target = WEB / fragment
    assert target.is_file(), f"router references {fragment!r} but {target.relative_to(ROOT)} does not exist"


# ----------------------------------------------------------------- 4. validator

def test_validate_data_exits_zero():
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    proc = subprocess.run(
        [sys.executable, str(VALIDATOR)],
        cwd=str(ROOT), capture_output=True, text=True, timeout=300, env=env,
    )
    assert proc.returncode == 0, f"validate_data.py exited {proc.returncode}\n{proc.stdout}\n{proc.stderr}"
