"""Static accessibility checks for markup that web/js/*.js builds at runtime.

These are heuristics over source text, not a DOM run:
  * tabindex > 0 set through setAttribute, the tabindex/tabIndex properties, or a
    tabindex key in an object literal.
  * Buttons created with el('button', ...), document.createElement('button') or
    <button> inside a template literal must carry aria-label or visible text.
  * <input>, <select> and <textarea> written into template literals must carry an
    aria-label or aria-labelledby (labels are assumed to be in the parent markup).

Run:  python -m pytest tests/a11y/test_js_markup.py -q
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "web"
EXCLUDED_DIRS = {"vendor", "lite"}


def js_files() -> list[Path]:
    out = []
    for p in sorted(WEB.rglob("*.js")):
        if EXCLUDED_DIRS.intersection(p.relative_to(WEB).parts):
            continue
        out.append(p)
    return out


def rel(p: Path) -> str:
    return p.relative_to(ROOT).as_posix()


def line_of(text: str, pos: int) -> int:
    return text.count("\n", 0, pos) + 1


def balanced_args(text: str, open_paren: int) -> str:
    """Return the text inside the parentheses starting at text[open_paren] == '('."""
    depth = 0
    i = open_paren
    quote = None
    while i < len(text):
        ch = text[i]
        if quote:
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return text[open_paren + 1:i]
        i += 1
    return text[open_paren + 1:]


def split_top_level(args: str) -> list[str]:
    parts, depth, quote, cur = [], 0, None, []
    i = 0
    while i < len(args):
        ch = args[i]
        if quote:
            cur.append(ch)
            if ch == "\\" and i + 1 < len(args):
                cur.append(args[i + 1])
                i += 2
                continue
            if ch == quote:
                quote = None
        elif ch in "'\"`":
            quote = ch
            cur.append(ch)
        elif ch in "([{":
            depth += 1
            cur.append(ch)
        elif ch in ")]}":
            depth -= 1
            cur.append(ch)
        elif ch == "," and depth == 0:
            parts.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
        i += 1
    if "".join(cur).strip():
        parts.append("".join(cur).strip())
    return parts


_NAME_KEY = re.compile(r"""(?:^|[,{\s])(?:['"]?(?:aria-label|aria-labelledby|text|textContent|title)['"]?)\s*:""")


def has_nonempty_text_arg(parts: list[str]) -> bool:
    """True if a child/text argument (not the attribute object) carries a label.

    Accepts a string/template literal, an identifier, or an array literal that
    holds at least one non-empty string. Attribute objects are checked separately
    for name keys (text:, textContent:, aria-label:).
    """
    for p in parts[1:]:
        if p.startswith("{"):
            if _NAME_KEY.search(p):
                return True
            continue
        if p in ("''", '""', "``", "undefined", "null"):
            continue
        if p[:1] in "'\"`" and len(p) > 2:
            return True
        if p.startswith("[") and re.search(r"""['"`][^'"`]*\S[^'"`]*['"`]""", p):
            return True
        if re.match(r"^[A-Za-z_][\w.]*$", p):  # identifier, assume it holds text
            return True
    return False


JS_FILES = js_files()


# ---------------------------------------------------------------------------
# tabindex
# ---------------------------------------------------------------------------

_TABINDEX_PATTERNS = [
    re.compile(r"""setAttribute\(\s*['"]tabindex['"]\s*,\s*['"]?(\d+)['"]?\s*\)"""),
    re.compile(r"""\btabIndex\s*=\s*(-?\d+)\b"""),
    re.compile(r"""['"]?tabindex['"]?\s*:\s*['"]?(-?\d+)['"]?"""),
]


@pytest.mark.parametrize("path", JS_FILES, ids=[rel(p) for p in JS_FILES])
def test_js_sets_no_positive_tabindex(path):
    text = path.read_text(encoding="utf-8")
    bad = []
    for pat in _TABINDEX_PATTERNS:
        for m in pat.finditer(text):
            value = int(m.group(1))
            if value > 0:
                bad.append(f"{rel(path)}:{line_of(text, m.start())} tabindex={value}")
    assert not bad, "\n".join(bad)


# ---------------------------------------------------------------------------
# Buttons built in JS
# ---------------------------------------------------------------------------

_EL_BUTTON = re.compile(r"""\bel\(\s*['"]button['"]\s*,""")
_CREATE_BUTTON = re.compile(r"""createElement\(\s*['"]button['"]\s*\)""")
_TPL_BUTTON = re.compile(r"<button\b[^>]*>", re.IGNORECASE)


@pytest.mark.parametrize("path", JS_FILES, ids=[rel(p) for p in JS_FILES])
def test_js_built_buttons_have_names(path):
    text = path.read_text(encoding="utf-8")
    problems = []

    for m in _EL_BUTTON.finditer(text):
        open_paren = text.index("(", m.start())
        args = balanced_args(text, open_paren)
        parts = split_top_level(args)
        if "aria-label" in args or "aria-labelledby" in args:
            continue
        if not has_nonempty_text_arg(parts):
            problems.append(f"{rel(path)}:{line_of(text, m.start())} el('button') without text or aria-label")

    for m in _CREATE_BUTTON.finditer(text):
        window = text[m.start(): m.start() + 900]
        if "aria-label" in window or re.search(r"textContent\s*=\s*['\"`][^'\"`]+['\"`]", window) \
                or re.search(r"textContent\s*=\s*\w", window) or "innerText" in window:
            continue
        problems.append(f"{rel(path)}:{line_of(text, m.start())} createElement('button') without name in next 900 chars")

    for m in _TPL_BUTTON.finditer(text):
        tag_text = m.group(0)
        if "aria-label" in tag_text or "aria-labelledby" in tag_text:
            continue
        close = text.find("</button>", m.end())
        inner = text[m.end(): close] if close != -1 else ""
        inner_text = re.sub(r"<[^>]+>", "", inner)
        inner_text = re.sub(r"\$\{[^}]*\}", "X", inner_text).strip()
        if not inner_text:
            problems.append(f"{rel(path)}:{line_of(text, m.start())} template <button> has no text or aria-label")

    assert not problems, "\n".join(problems)


# ---------------------------------------------------------------------------
# Form controls written as template markup in JS
# ---------------------------------------------------------------------------

_TPL_CONTROL = re.compile(r"<(input|select|textarea)\b[^>]*>", re.IGNORECASE)


@pytest.mark.parametrize("path", JS_FILES, ids=[rel(p) for p in JS_FILES])
def test_js_template_controls_have_names(path):
    text = path.read_text(encoding="utf-8")
    problems = []
    for m in _TPL_CONTROL.finditer(text):
        tag_text = m.group(0)
        if re.search(r"type=[\"']hidden[\"']", tag_text):
            continue
        if "aria-label" in tag_text or "aria-labelledby" in tag_text:
            continue
        problems.append(f"{rel(path)}:{line_of(text, m.start())} <{m.group(1)}> in JS template has no aria-label")
    assert not problems, "\n".join(problems)
