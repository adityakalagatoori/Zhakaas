"""Static accessibility checks for every HTML page under web/.

Checks (web/ only; web/vendor and web/lite are excluded if present):
  1. Every interactive element (button, a[href], input, select, textarea) has an
     accessible name from its markup: aria-label, aria-labelledby, visible text,
     a <label for> or wrapping <label>, a title, or (for submit/reset buttons) value.
     A placeholder alone does not count as a name.
  2. No element uses tabindex greater than 0.
  3. Each page's styles (inline, linked, and JS-injected CSS it loads) define a
     :focus-visible rule, so keyboard focus is visible.
  4. The document declares a lang attribute on <html>.

Run:  python -m pytest tests/a11y/test_markup.py -q
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
EXCLUDED_DIRS = {"vendor", "lite"}

INTERACTIVE = {"button", "a", "input", "select", "textarea"}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
        "param", "source", "track", "wbr"}


def html_pages() -> list[Path]:
    pages = []
    for p in sorted(WEB.rglob("*.html")):
        if EXCLUDED_DIRS.intersection(p.relative_to(WEB).parts):
            continue
        pages.append(p)
    return pages


def js_files() -> list[Path]:
    files = []
    for p in sorted(WEB.rglob("*.js")):
        if EXCLUDED_DIRS.intersection(p.relative_to(WEB).parts):
            continue
        files.append(p)
    return files


def rel(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


# ---------------------------------------------------------------------------
# HTML parsing
# ---------------------------------------------------------------------------

@dataclass
class Node:
    tag: str
    attrs: dict[str, str]
    line: int
    text: list[str] = field(default_factory=list)
    labels: list["Node"] = field(default_factory=list)  # ancestor <label> nodes


class PageIndex(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[Node] = []
        self.all_nodes: list[Node] = []
        self.ids: set[str] = set()
        self.html_lang: str | None = None
        self.label_for: set[str] = set()
        self.links: list[tuple[str, str]] = []
        self.inline_styles: list[str] = []
        self.scripts: list[str] = []
        self._in_style = False
        self._style_buf: list[str] = []

    def handle_starttag(self, tag, attrs):
        a = {k: (v if v is not None else "") for k, v in attrs}
        line, _ = self.getpos()
        if "id" in a:
            self.ids.add(a["id"])
        if tag == "html":
            self.html_lang = a.get("lang", "").strip()
        if tag == "link" and "stylesheet" in a.get("rel", "").lower():
            self.links.append(("css", a.get("href", "")))
        if tag == "script" and a.get("src"):
            self.scripts.append(a["src"])
        if tag == "style":
            self._in_style = True
            self._style_buf = []
        if tag == "label" and a.get("for"):
            self.label_for.add(a["for"])
        node = Node(tag, a, line)
        if tag == "label":
            # propagate the label to every open node so controls can find it
            pass
        if tag not in VOID:
            # Attach to open ancestors' label list only for controls later.
            self.stack.append(node)
        self.all_nodes.append(node)
        if tag == "input" or tag in ("select", "textarea"):
            node.labels = [n for n in self.stack if n.tag == "label"]

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        # void/self-closed elements never get an end tag
        if self.stack and self.stack[-1].tag == tag and tag in VOID | {"path", "circle", "rect", "line", "polygon", "use"}:
            self.stack.pop()

    def handle_endtag(self, tag):
        if tag == "style" and self._in_style:
            self.inline_styles.append("".join(self._style_buf))
            self._in_style = False
        for i in range(len(self.stack) - 1, -1, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if self._in_style:
            self._style_buf.append(data)
            return
        for n in self.stack:
            n.text.append(data)


def parse_page(path: Path) -> PageIndex:
    idx = PageIndex()
    idx.feed(path.read_text(encoding="utf-8"))
    idx.close()
    return idx


def _visible_text(node: Node) -> str:
    return re.sub(r"\s+", " ", "".join(node.text)).strip()


def accessible_name_problem(node: Node, idx: PageIndex) -> str | None:
    """Return None if the element has an accessible name, else a reason string."""
    a = node.attrs
    if a.get("aria-label", "").strip():
        return None
    if a.get("aria-labelledby", "").strip():
        refs = a["aria-labelledby"].split()
        if all(r in idx.ids for r in refs):
            return None
        return f"aria-labelledby points at missing id {refs}"
    if a.get("title", "").strip():
        return None

    if node.tag == "input":
        itype = a.get("type", "text").lower()
        if itype == "hidden":
            return None
        if itype in ("submit", "reset", "button"):
            if a.get("value", "").strip():
                return None
            return "button-type input without value"
        if itype == "image":
            return None if a.get("alt", "").strip() else "image input without alt"

    if node.tag in ("button", "a"):
        if _visible_text(node):
            return None
        return f"<{node.tag}> has no text content"

    # input / select / textarea: need a label
    if a.get("id") and a["id"] in idx.label_for:
        return None
    for lbl in node.labels:
        if _visible_text(lbl):
            return None
    if a.get("placeholder"):
        return "relies on placeholder only (not a valid accessible name)"
    return "form control has no <label> or aria-label"


def interactive_nodes(idx: PageIndex) -> list[Node]:
    out = []
    for n in idx.all_nodes:
        if n.tag not in INTERACTIVE:
            continue
        if n.tag == "a" and "href" not in n.attrs:
            continue
        out.append(n)
    return out


# ---------------------------------------------------------------------------
# Tests: HTML pages
# ---------------------------------------------------------------------------

PAGES = html_pages()


def test_html_pages_discovered():
    names = {p.name for p in PAGES}
    for required in ("index.html", "factory.html", "supplier.html", "ops.html", "landing.html"):
        assert required in names, f"{required} not found under web/"


@pytest.mark.parametrize("page", PAGES, ids=[rel(p) for p in PAGES])
def test_interactive_elements_have_accessible_name(page):
    idx = parse_page(page)
    problems = []
    for n in interactive_nodes(idx):
        reason = accessible_name_problem(n, idx)
        if reason:
            ident = n.attrs.get("id") or n.attrs.get("name") or n.attrs.get("data-tab") or n.attrs.get("data-range") or ""
            problems.append(f"{rel(page)}:{n.line} <{n.tag}> {ident!s}: {reason}")
    assert not problems, "unnamed interactive elements:\n" + "\n".join(problems)


@pytest.mark.parametrize("page", PAGES, ids=[rel(p) for p in PAGES])
def test_no_positive_tabindex_in_html(page):
    idx = parse_page(page)
    bad = []
    for n in idx.all_nodes:
        ti = n.attrs.get("tabindex")
        if ti is None:
            continue
        try:
            if int(ti) > 0:
                bad.append(f"{rel(page)}:{n.line} <{n.tag}> tabindex={ti}")
        except ValueError:
            bad.append(f"{rel(page)}:{n.line} <{n.tag}> non-integer tabindex={ti}")
    assert not bad, "\n".join(bad)


def _page_css(page: Path, idx: PageIndex) -> str:
    chunks = list(idx.inline_styles)
    for _, href in idx.links:
        if href.startswith(("http:", "https:", "//")):
            continue
        target = (page.parent / href).resolve()
        if target.exists():
            chunks.append(target.read_text(encoding="utf-8"))
    for src in idx.scripts:
        if src.startswith(("http:", "https:", "//")):
            continue
        target = (page.parent / src).resolve()
        if target.exists():
            chunks.append(target.read_text(encoding="utf-8"))
    return "\n".join(chunks)


def is_full_document(page: Path) -> bool:
    """True for a real <html> document. Comments are stripped so '<html>' in a comment does not count."""
    src = re.sub(r"<!--.*?-->", "", page.read_text(encoding="utf-8"), flags=re.DOTALL)
    return re.search(r"<html\b", src, re.IGNORECASE) is not None


def _host_css(host: Path) -> str:
    return _page_css(host, parse_page(host))


def host_page(page: Path) -> Path | None:
    """Fragments are rendered into a host page, which loads the CSS they rely on.

    web/sections/* are injected by web/landing.html; web/views/* by the web/index.html shell.
    """
    if page.parent.name == "sections":
        return WEB / "landing.html"
    if page.parent.name == "views":
        return WEB / "index.html"
    return None


@pytest.mark.parametrize("page", PAGES, ids=[rel(p) for p in PAGES])
def test_page_defines_focus_visible_style(page):
    idx = parse_page(page)
    css = _page_css(page, idx)
    host = host_page(page)
    if host is not None:
        css = css + "\n" + _host_css(host)  # fragment: judged against the host it is loaded into
    elif not is_full_document(page):
        css = css + "\n" + _host_css(WEB / "index.html")
    assert ":focus-visible" in css, f"{rel(page)} loads no :focus-visible rule (inline, linked or script CSS)"


@pytest.mark.parametrize("page", [p for p in PAGES if is_full_document(p)],
                         ids=[rel(p) for p in PAGES if is_full_document(p)])
def test_html_has_lang(page):
    idx = parse_page(page)
    assert idx.html_lang, f"{rel(page)} <html> has no lang attribute"


# ---------------------------------------------------------------------------
# Tests: theme.css focus rules
# ---------------------------------------------------------------------------

def test_theme_focus_visible_rule_exists():
    css = (WEB / "theme.css").read_text(encoding="utf-8")
    assert re.search(r":focus-visible\s*\{[^}]*outline:\s*\d+px", css), \
        "theme.css must define a :focus-visible rule with a visible outline"


def test_theme_removes_focus_outline_only_with_replacement():
    """theme.css:170 hides :focus outlines; that is only acceptable if :focus-visible restores one."""
    css = (WEB / "theme.css").read_text(encoding="utf-8")
    if re.search(r":focus\s*\{\s*outline:\s*none", css):
        assert re.search(r":focus-visible\s*\{[^}]*outline", css), \
            "theme.css hides :focus outline without a :focus-visible replacement"
