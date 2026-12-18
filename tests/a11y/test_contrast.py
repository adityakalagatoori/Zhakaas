"""WCAG 2.1 AA contrast checks for the SpareSetu dark theme.

Source of truth: web/theme.css (:root tokens). Every test computes the contrast
ratio from the hex values with the WCAG relative-luminance formula, then asserts
the AA threshold for that pairing:

  * body text ............................ 4.5 : 1   (WCAG 1.4.3)
  * large text (>=24px, or >=18.66px bold) 3.0 : 1   (WCAG 1.4.3)
  * UI boundaries, focus rings, icons ..... 3.0 : 1   (WCAG 1.4.11)

Run:  python -m pytest tests/a11y/test_contrast.py -q
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
THEME_CSS = ROOT / "web" / "theme.css"

BODY = 4.5
LARGE = 3.0
NONTEXT = 3.0

_TOKEN_RE = re.compile(r"--([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;")


def load_tokens(path: Path = THEME_CSS) -> dict[str, str]:
    """Return {token_name: '#rrggbb'} for every six-digit hex custom property."""
    text = path.read_text(encoding="utf-8")
    return {m.group(1): m.group(2).lower() for m in _TOKEN_RE.finditer(text)}


def _channel_to_linear(value: int) -> float:
    c = value / 255.0
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4


def relative_luminance(hex_color: str) -> float:
    h = hex_color.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
    return (
        0.2126 * _channel_to_linear(r)
        + 0.7152 * _channel_to_linear(g)
        + 0.0722 * _channel_to_linear(b)
    )


def contrast_ratio(fg: str, bg: str) -> float:
    l1 = relative_luminance(fg)
    l2 = relative_luminance(bg)
    hi, lo = max(l1, l2), min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)


TOKENS = load_tokens()

# (label, foreground, background, threshold, where-used)
# Foreground/background are either a token name (no leading --) or a literal hex.
PAIRS: list[tuple[str, str, str, float, str]] = [
    # --- Core text on surfaces -------------------------------------------------
    ("text on page bg", "text", "bg", BODY, "theme.css:41 on :32 (html/body)"),
    ("text on surface", "text", "surface", BODY, "theme.css:41 on :34 (.table, .card)"),
    ("text on surface-2", "text", "surface-2", BODY, "theme.css:41 on :35 (.btn, .input)"),
    ("text on surface-3", "text", "surface-3", BODY, "theme.css:41 on :36 (toast, thead)"),
    ("text-2 on bg (labels)", "text-2", "bg", BODY, "theme.css:462 .label"),
    ("text-2 on surface-3 (chip)", "text-2", "surface-3", BODY, "theme.css:834 .chip"),
    ("text-2 on surface-2 (stepper done)", "text-2", "surface-2", BODY, "theme.css:643 .step.is-done"),
    ("muted on bg (help, small)", "muted", "bg", BODY, "theme.css:159,511 .small/.help"),
    ("muted on surface", "muted", "surface", BODY, "theme.css:322 .kpi-label on surface"),
    ("muted on surface-2", "muted", "surface-2", BODY, "theme.css:358 .badge on surface-2"),
    ("muted on surface-3 (table head)", "muted", "surface-3", BODY, "theme.css:413 .table thead th"),
    ("muted on bg-elev (empty state)", "muted", "bg-elev", BODY, "theme.css:705 .empty-state"),
    ("muted on surface-hover (row hover)", "muted", "surface-hover", BODY, "theme.css:421 row hover"),
    ("muted on surface-3 (.badge-open)", "muted", "surface-3", BODY, "theme.css:363 .badge-open"),
    ("placeholder #6f806f on surface-2", "#6f806f", "surface-2", BODY, "theme.css:491 ::placeholder"),
    ("tab muted on bg", "muted", "bg", BODY, "theme.css:681 .tab (inactive)"),
    ("step muted on bg", "muted", "bg", BODY, "theme.css:614 .step (ahead)"),

    # --- Accent, link and status colours --------------------------------------
    ("link on bg", "link", "bg", BODY, "theme.css:162 a"),
    ("link on surface", "link", "surface", BODY, "theme.css:162 a inside cards"),
    ("link on info-soft (.badge-matched)", "link", "info-soft", BODY, "theme.css:365"),
    ("accent on bg", "accent", "bg", BODY, "theme.css:204 .text-accent, :689 tab"),
    ("accent on surface-2 (btn-secondary)", "accent", "surface-2", BODY, "theme.css:243"),
    ("accent on surface (.step.is-current)", "accent", "surface", BODY, "theme.css:647"),
    ("accent-hover on accent-soft (.badge-delivered)", "accent-hover", "accent-soft", BODY, "theme.css:373"),
    ("text-on-accent on accent (.btn-primary)", "text-on-accent", "accent", BODY, "theme.css:240"),
    ("text-on-accent on accent-hover (.btn-primary:hover)", "text-on-accent", "accent-hover", BODY, "theme.css:241"),
    ("text-on-accent on accent (.badge-accepted)", "text-on-accent", "accent", BODY, "theme.css:369"),
    ("warn on bg (.text-warn, .req)", "warn", "bg", BODY, "theme.css:205,463"),
    ("warn on surface-2 (.kpi-delta.is-flat)", "warn", "surface-2", BODY, "theme.css:339"),
    ("warn on warn-soft (.badge-held)", "warn", "warn-soft", BODY, "theme.css:367"),
    ("warn-text on warn-soft (.badge-no_match)", "warn-text", "warn-soft", BODY, "theme.css:377"),
    ("warn-text on warn-soft (.alert-warning)", "warn-text", "warn-soft", BODY, "theme.css:553"),
    ("danger on bg (.text-danger)", "danger", "bg", BODY, "theme.css:206"),
    ("danger on surface-2 (.btn-danger)", "danger", "surface-2", BODY, "theme.css:246"),
    ("danger on danger-soft (.badge-dispatch_failed)", "danger", "danger-soft", BODY, "theme.css:379"),
    ("danger on surface-2 (.kpi-delta.is-down)", "danger", "surface-2", BODY, "theme.css:338"),
    ("danger on surface-2 (.error text)", "danger", "surface-2", BODY, "theme.css:512 inside form field"),
    ("#ffd6d6 on danger-soft (.alert-danger)", "#ffd6d6", "danger-soft", BODY, "theme.css:555"),
    ("text-on-accent on danger (.btn-danger-solid)", "text-on-accent", "danger", BODY, "theme.css:248"),
    ("link on surface-2 (.btn-ghost)", "link", "surface-2", BODY, "theme.css:251"),
    ("info on info-soft (.alert-info)", "info", "info-soft", BODY, "theme.css:549"),

    # --- Large text (kpi values are clamp(28px..40px), headings are bold) -----
    ("accent on surface-2 (.kpi-value, large)", "accent", "surface-2", LARGE, "theme.css:331"),
    ("warn on surface-2 (.kpi-warn value, large)", "warn", "surface-2", LARGE, "theme.css:341"),
    ("danger on surface-2 (.kpi-danger value, large)", "danger", "surface-2", LARGE, "theme.css:343"),
    ("text on bg (h1/h2 headings, large bold)", "text", "bg", LARGE, "theme.css:154-156"),

    # --- Non-text: focus, borders, icons, progress -----------------------------
    ("focus ring on bg", "focus", "bg", NONTEXT, "theme.css:171 :focus-visible"),
    ("focus ring on surface-2 (input focus)", "focus", "surface-2", NONTEXT, "theme.css:494 .input:focus"),
    ("input border line-strong on surface-2", "line-strong", "surface-2", NONTEXT, "theme.css:473 .input border"),
    ("input border line-strong on bg", "line-strong", "bg", NONTEXT, "theme.css:473 on page bg"),
    ("button border line-strong on surface-2", "line-strong", "surface-2", NONTEXT, "theme.css:218 .btn border"),
    ("select chevron accent on surface-2", "accent", "surface-2", NONTEXT, "theme.css:484-485 .select arrow"),
    ("step connector line-strong on bg", "line-strong", "bg", NONTEXT, "theme.css:637 .step::after"),
    ("step alert icon danger on bg", "danger", "bg", NONTEXT, "theme.css:655 .step.is-alert"),
    ("warn icon on surface-2 (.alert-icon)", "warn", "surface-2", NONTEXT, "theme.css:554"),
    ("chip border line-strong on surface-3", "line-strong", "surface-3", NONTEXT, "theme.css:832 .chip border"),
]


def _resolve(ref: str) -> str:
    if ref.startswith("#"):
        return ref.lower()
    if ref not in TOKENS:
        raise KeyError(f"token --{ref} not defined in web/theme.css :root")
    return TOKENS[ref]


# ---------------------------------------------------------------------------
# Calculator sanity checks (guard the maths before trusting the pair results)
# ---------------------------------------------------------------------------

def test_calculator_black_on_white_is_21():
    assert contrast_ratio("#000000", "#ffffff") == pytest.approx(21.0, abs=0.01)


def test_calculator_is_symmetric():
    assert contrast_ratio("#3ddc84", "#000000") == pytest.approx(
        contrast_ratio("#000000", "#3ddc84")
    )


def test_theme_tokens_parsed():
    for required in ("bg", "text", "muted", "accent", "link", "warn", "danger", "focus", "line-strong"):
        assert required in TOKENS, f"--{required} missing from theme.css :root"


# ---------------------------------------------------------------------------
# Pair checks
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "label, fg, bg, threshold, where",
    PAIRS,
    ids=[p[0] for p in PAIRS],
)
def test_token_pair_meets_wcag_aa(label, fg, bg, threshold, where):
    fg_hex = _resolve(fg)
    bg_hex = _resolve(bg)
    ratio = contrast_ratio(fg_hex, bg_hex)
    assert ratio >= threshold, (
        f"{label}: {fg_hex} on {bg_hex} = {ratio:.2f}:1, needs {threshold}:1 ({where})"
    )
