"""Static checks for the SpareSetu web frontend.

Parses every HTML page under web/ with html.parser and checks structure,
accessibility basics, CSP-friendliness (no inline on* handlers), local asset
references, JS syntax via `node --check`, and that every hash route in
web/js/router.js points at an existing view fragment and page module.

Nothing here edits source files. Broken references are reported in assertion
messages rather than being filtered out.
"""

from __future__ import annotations

import re
import shutil
import subprocess
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
WEB_ROOT = REPO_ROOT / "web"
ROUTER_JS = WEB_ROOT / "js" / "router.js"

EXCLUDED_DIRS = {"lite", "vendor"}
EXCLUDED_FILES = {WEB_ROOT / "icons" / "preview.html"}


def _is_excluded(path: Path) -> bool:
    rel_parts = path.relative_to(WEB_ROOT).parts
    return any(part in EXCLUDED_DIRS for part in rel_parts[:-1]) or path in EXCLUDED_FILES


def _iter_files(suffix: str) -> list[Path]:
    return sorted(
        p for p in WEB_ROOT.rglob(f"*{suffix}") if p.is_file() and not _is_excluded(p)
    )


HTML_PAGES = _iter_files(".html")
JS_FILES = _iter_files(".js")


def _rel(path: Path) -> str:
    return path.relative_to(REPO_ROOT).as_posix()


class _PageScanner(HTMLParser):
    """Collects the facts the static checks need from one HTML document."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.html_lang_seen = False
        self.html_lang_value = ""
        self.title_seen = False
        self.title_text = ""
        self._in_title = False
        self.viewport_seen = False
        self.main_count = 0
        self.inline_handlers: list[str] = []
        self.asset_refs: list[tuple[str, str]] = []  # (tag, raw href/src)
        self.imgs_missing_alt: list[str] = []  # "line N: <img ...>"

    def handle_starttag(self, tag, attrs):
        attr = {k.lower(): (v if v is not None else "") for k, v in attrs}
        if tag == "html":
            self.html_lang_seen = "lang" in attr
            self.html_lang_value = attr.get("lang", "")
        elif tag == "title":
            self._in_title = True
        elif tag == "meta" and attr.get("name", "").lower() == "viewport":
            self.viewport_seen = True
        elif tag == "main":
            self.main_count += 1
        elif tag == "script" and attr.get("src"):
            self.asset_refs.append(("script", attr["src"]))
        elif tag == "link" and "stylesheet" in attr.get("rel", "").lower().split():
            if attr.get("href"):
                self.asset_refs.append(("link", attr["href"]))
        elif tag == "img" and "alt" not in attr:
            line, _col = self.getpos()
            self.imgs_missing_alt.append(f"line {line}: {self.get_starttag_text()}")

        for name in attr:
            if name.startswith("on"):
                self.inline_handlers.append(f"<{tag} {name}=...>")

    def handle_endtag(self, tag):
        if tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._in_title:
            self.title_text += data


def _scan(path: Path) -> _PageScanner:
    scanner = _PageScanner()
    scanner.feed(path.read_text(encoding="utf-8"))
    scanner.close()
    return scanner


def _resolve_local(base_file: Path, ref: str) -> Path | None:
    """Return the on-disk target for a local reference, or None if it is not local."""
    parts = urlsplit(ref.strip())
    if parts.scheme or parts.netloc or ref.strip().startswith(("#", "//")):
        return None  # data:, http(s):, mailto:, protocol-relative, or fragment-only
    path_part = unquote(parts.path)
    if not path_part:
        return None
    if path_part.startswith("/"):
        return WEB_ROOT / path_part.lstrip("/")
    return (base_file.parent / path_part).resolve()


# ---------------------------------------------------------------------------
# Per-page checks
# ---------------------------------------------------------------------------

@pytest.fixture(scope="module")
def scanned_pages():
    return {p: _scan(p) for p in HTML_PAGES}


def test_html_pages_discovered():
    assert HTML_PAGES, "no HTML pages found under web/ (after exclusions)"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_has_lang(page, scanned_pages):
    s = scanned_pages[page]
    assert s.html_lang_seen and s.html_lang_value.strip(), f"{_rel(page)}: <html> is missing a non-empty lang attribute"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_has_title(page, scanned_pages):
    s = scanned_pages[page]
    assert s.title_text.strip(), f"{_rel(page)}: missing or empty <title>"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_has_viewport_meta(page, scanned_pages):
    assert scanned_pages[page].viewport_seen, f"{_rel(page)}: missing <meta name=\"viewport\">"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_has_exactly_one_main(page, scanned_pages):
    count = scanned_pages[page].main_count
    assert count == 1, f"{_rel(page)}: expected exactly one <main> element, found {count}"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_has_no_inline_event_handlers(page, scanned_pages):
    handlers = scanned_pages[page].inline_handlers
    assert not handlers, f"{_rel(page)}: inline event handlers found (breaks CSP): {handlers}"


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_local_assets_exist(page, scanned_pages):
    missing = []
    for tag, ref in scanned_pages[page].asset_refs:
        target = _resolve_local(page, ref)
        if target is None:
            continue
        if not target.is_file():
            missing.append(f"<{tag} {ref}> -> {_rel(target) if target.is_relative_to(REPO_ROOT) else target}")
    assert not missing, f"{_rel(page)}: broken local references:\n  " + "\n  ".join(missing)


@pytest.mark.parametrize("page", HTML_PAGES, ids=lambda p: _rel(p))
def test_page_images_have_alt(page, scanned_pages):
    bad = scanned_pages[page].imgs_missing_alt
    assert not bad, f"{_rel(page)}: <img> without alt attribute:\n  " + "\n  ".join(bad)


# ---------------------------------------------------------------------------
# JS syntax
# ---------------------------------------------------------------------------

NODE = shutil.which("node")


@pytest.mark.skipif(NODE is None, reason="node not on PATH; cannot run node --check")
@pytest.mark.parametrize("js", JS_FILES, ids=lambda p: _rel(p))
def test_js_file_passes_node_check(js):
    result = subprocess.run(
        [NODE, "--check", str(js)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 0, f"node --check failed for {_rel(js)}:\n{result.stderr.strip()}"


def test_js_files_discovered():
    assert JS_FILES, "no JS files found under web/ (after exclusions)"


# ---------------------------------------------------------------------------
# Router routes
# ---------------------------------------------------------------------------

_ROUTE_RE = re.compile(
    r"""^\s*(?P<name>[A-Za-z_][\w]*)\s*:\s*\{\s*title:\s*"[^"]*",\s*"""
    r"""fragment:\s*"(?P<fragment>[^"]*)",\s*module:\s*(?:null|"(?P<module>[^"]*)")\s*\}""",
    re.MULTILINE,
)


def _parse_routes() -> dict[str, dict[str, str | None]]:
    text = ROUTER_JS.read_text(encoding="utf-8")
    block = re.search(r"export const ROUTES = \{(?P<body>.*?)\n\};", text, flags=re.DOTALL)
    assert block, f"could not find ROUTES object in {_rel(ROUTER_JS)}"
    routes: dict[str, dict[str, str | None]] = {}
    for m in _ROUTE_RE.finditer(block.group("body")):
        routes[m.group("name")] = {"fragment": m.group("fragment"), "module": m.group("module")}
    return routes


ROUTES = _parse_routes()


def test_router_declares_routes():
    assert ROUTES, "no routes parsed from web/js/router.js"


@pytest.mark.parametrize("route", sorted(ROUTES), ids=lambda r: f"route:{r}")
def test_route_fragment_exists(route):
    fragment = ROUTES[route]["fragment"]
    # The router fetches fragments relative to the web/ root.
    target = WEB_ROOT / fragment
    assert target.is_file(), (
        f"route '{route}' fragment '{fragment}' does not exist "
        f"(expected {_rel(target) if target.is_relative_to(REPO_ROOT) else target})"
    )


@pytest.mark.parametrize("route", sorted(ROUTES), ids=lambda r: f"route:{r}")
def test_route_module_exists(route):
    module = ROUTES[route]["module"]
    if module is None:
        pytest.skip(f"route '{route}' has no page module (module: null)")
    # Module specifiers are relative to web/js/, where router.js lives.
    target = (ROUTER_JS.parent / module).resolve()
    assert target.is_file(), (
        f"route '{route}' module '{module}' does not exist "
        f"(expected {_rel(target) if target.is_relative_to(REPO_ROOT) else target})"
    )
