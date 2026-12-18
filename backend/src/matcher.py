"""SpareSetu part-name matching: normalization, spec parsing, spec compatibility, scoring.

Owner: P3. Standard library only (difflib, unicodedata, re).

Public API (see CONTRACT.md):
    normalize(text) -> str
    parse_spec(text) -> dict
    spec_compatible(query_spec, part_spec) -> (bool, list[str])
    match_text(text, parts) -> list[(part, score, notes)]   top 5, sorted desc
"""

from __future__ import annotations

import difflib
import math
import re
import unicodedata
from collections.abc import Mapping
from typing import Any

MAX_QUERY_CHARS = 500
NORMALIZE_MAX_CHARS = 200    # normalize() input cap; equals the API part_query limit
TOP_K = 5
MIN_TEXT_EVIDENCE = 0.05     # any real textual overlap is kept as a weak candidate (below 0.8 it never auto-matches)
SPEC_MISMATCH_CAP = 0.4
WEAK_EVIDENCE = 0.5          # below this textual evidence a candidate is only a weak hint
WEAK_CAP = 0.3

W_PN = 0.30
W_ALIAS = 0.35
W_FUZZY = 0.20
W_SPEC = 0.15

# (absolute tolerance, relative tolerance) per numeric spec key.
_SPEC_TOL: dict[str, tuple[float, float]] = {
    "bore_mm": (0.5, 0.0),
    "od_mm": (0.5, 0.0),
    "width_mm": (0.5, 0.0),
    "voltage_v": (0.0, 0.05),
    "rpm": (0.0, 0.10),
    "shaft_mm": (0.5, 0.0),
}

# Devanagari (Hindi / Marathi) terms -> Latin canonical tokens. Keys are NFKC-normalized below.
_TRANSLIT_RAW = {
    # bearing
    "बेअरिंग": "bearing", "बेयरिंग": "bearing", "बियरिंग": "bearing", "बीयरिंग": "bearing",
    "बेरिंग": "bearing", "बेअरींग": "bearing", "बेयरींग": "bearing", "बियरिंग्स": "bearing",
    "बेअरिंग्स": "bearing",
    # belt
    "बेल्ट": "belt", "पट्टा": "belt", "पट्टी": "belt", "बेल्टिंग": "belt",
    # sensor
    "सेन्सर": "sensor", "सेंसर": "sensor", "सेंसॉर": "sensor", "सेन्सॉर": "sensor",
    # valve
    "व्हॉल्व": "valve", "व्हॉल्व्ह": "valve", "वॉल्व": "valve", "वाल्व": "valve",
    "व्हाल्व": "valve", "झडप": "valve",
    # motor
    "मोटर": "motor", "मोटार": "motor",
    # gearbox / gear
    "गिअरबॉक्स": "gearbox", "गियरबॉक्स": "gearbox", "गिअर": "gear", "गियर": "gear",
    # seal
    "सील": "seal", "सिल": "seal",
    # units and counts
    "मिमी": "mm", "मिलीमीटर": "mm", "नग": "nos", "जोडी": "pair",
    "वोल्ट": "volt", "व्होल्ट": "volt", "आरपीएम": "rpm",
}
_TRANSLIT = {unicodedata.normalize("NFKC", k).lower(): v for k, v in _TRANSLIT_RAW.items()}

# Latin abbreviations seen on paper ledgers and SMS.
_ABBREV = {
    "brg": "bearing", "brgs": "bearing", "bearings": "bearing",
    "sens": "sensor", "sensors": "sensor",
    "vlv": "valve", "valves": "valve",
    "mtr": "motor", "motors": "motor",
    "gbx": "gearbox",
    "belts": "belt", "seals": "seal",
}

# Bearing suffix tokens: 2RS / 2RSH / 2RS1 are rubber-sealed; 2Z / ZZ are metal-shielded.
_SUFFIX = {"2rs": "2rs", "2rsh": "2rs", "2rs1": "2rs", "2z": "zz", "zz": "zz"}
_SUFFIX_GLUE_RE = re.compile(r"(?<=\d)(?=(?:2rsh|2rs1|2rs|2z|zz)\b)")

_MM_GLUE_RE = re.compile(r"(?<=\d)\s*m\s*\.\s*m\s*\.?")   # "25 m.m." -> "25mm"
_MARATHI_MM_RE = re.compile(r"मि\s*\.?\s*मी\.?")           # "मि.मी." -> "मिमी"
_UNIT_SPACE_RE = re.compile(r"(\d)\s+(?:mm|m m)\b")         # "25 mm" -> "25mm"

_NUM = r"(\d+(?:\.\d+)?)"
_TRIPLET_RE = re.compile(
    r"(?<![\d.])" + _NUM + r"\s*x\s*" + _NUM + r"\s*x\s*" + _NUM + r"(?![\d.])"
)
_BORE_RE = re.compile(r"\b(?:bore|i\s?d|inner\s+dia\w*)\b\s*(?:dia\w*\s*)?[:=]?\s*" + _NUM)
_OD_RE = re.compile(r"\b(?:o\s?d|outer\s+dia\w*|outside\s+dia\w*|outer\s+diameter)\b\s*(?:dia\w*\s*)?[:=]?\s*" + _NUM)
_WIDTH_RE = re.compile(r"\b(?:width|thk|thick\w*|breadth)\b\s*[:=]?\s*" + _NUM)
_VOLT_RE = re.compile(r"(?<![\d.])" + _NUM + r"\s*(?:v|volt|volts|vac|vdc)\b(?!\s*belt)")
_RPM_RE = re.compile(r"(?<![\d.])" + _NUM + r"\s*(?:rpm|r\s*min|rev\s*min)\b")
_DESIG_RE = re.compile(
    r"(?<![\d.])(6\d{3}|7\d{3}|30\d{2}|32\d{2})(?:\s?(2rs|zz|c3))?"
    r"(?!\s*(?:mm|v|volt|volts|rpm|kg|nos|pcs|pair|set|m)\b)(?![\d.])"
)
_BEARING_BORE_BY_CODE = {0: 10, 1: 12, 2: 15, 3: 17}


# --------------------------------------------------------------------------- normalize

def _clean_chars(s: str) -> str:
    """Keep letters, digits, combining marks and decimal points; turn punctuation into spaces."""
    out: list[str] = []
    n = len(s)
    for i, ch in enumerate(s):
        if ch == ".":
            prev_d = i > 0 and s[i - 1].isdigit()
            next_d = i + 1 < n and s[i + 1].isdigit()
            out.append("." if (prev_d and next_d) else " ")
            continue
        cat = unicodedata.category(ch)
        if cat == "Nd":
            dec = unicodedata.decimal(ch, None)
            out.append(str(dec) if dec is not None else " ")
        elif cat == "Cf":            # zero-width joiners etc.: drop without splitting words
            continue
        elif ch.isspace():
            out.append(" ")
        elif ch.isalnum() or cat in ("Mn", "Mc", "Me"):
            out.append(ch)
        else:
            out.append(" ")
    return "".join(out)


def _map_token(tok: str) -> str:
    if tok in _TRANSLIT:
        return _TRANSLIT[tok]
    if tok in _ABBREV:
        return _ABBREV[tok]
    if tok in _SUFFIX:
        return _SUFFIX[tok]
    return tok


def normalize(text: str) -> str:
    """Lowercase, strip punctuation, unify 2RS/2Z suffixes, collapse mm, map Hindi/Marathi terms.

    Never raises: None gives "", non-strings are str()-ed, non-ASCII is accepted.
    """
    if text is None:
        return ""
    if not isinstance(text, str):
        text = str(text)
    text = text[:NORMALIZE_MAX_CHARS]  # bound work on hostile input; matches API part_query limit
    s = unicodedata.normalize("NFKC", text).lower()
    s = _MARATHI_MM_RE.sub("mm", s)
    s = _MM_GLUE_RE.sub("mm", s)
    s = _clean_chars(s)
    s = _SUFFIX_GLUE_RE.sub(" ", s)          # "6205zz" -> "6205 zz"
    s = " ".join(_map_token(t) for t in s.split())
    s = _UNIT_SPACE_RE.sub(r"\1mm", s)
    s = _UNIT_SPACE_RE.sub(r"\1mm", s)       # second pass for "25 mm mm"-style leftovers
    return " ".join(s.split())


# --------------------------------------------------------------------------- spec parsing

def _to_num(v: str) -> float | int | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f) or f <= 0 or f > 100000:
        return None
    return int(f) if f.is_integer() else f


def parse_spec(text: str) -> dict:
    """Extract bore_mm, od_mm, width_mm, voltage_v, rpm (and designation) where present.

    Returns {} for empty or non-string input. Bearing designations such as 6205 imply
    bore_mm (25) when no explicit bore is given.
    """
    if not isinstance(text, str) or not text.strip():
        return {}
    s = unicodedata.normalize("NFKC", text).lower()
    s = s.replace("×", "x").replace("*", " x ")
    s = normalize(s)
    spec: dict[str, Any] = {}

    is_seal = "seal" in s.split()
    m = _TRIPLET_RE.search(s)
    if m:
        first, second, width = (_to_num(g) for g in m.groups())
        if is_seal:          # oil seal size is shaft x bore x width
            if first is not None:
                spec["shaft_mm"] = first
            if second is not None:
                spec["bore_mm"] = second
        else:                # bearing-style size is bore x outside diameter x width
            if first is not None:
                spec["bore_mm"] = first
            if second is not None:
                spec["od_mm"] = second
        if width is not None:
            spec["width_mm"] = width

    for key, rx in (("bore_mm", _BORE_RE), ("od_mm", _OD_RE), ("width_mm", _WIDTH_RE)):
        m = rx.search(s)      # explicit labels override the triplet
        if m:
            val = _to_num(m.group(1))
            if val is not None:
                spec[key] = val

    m = _VOLT_RE.search(s)
    if m:
        val = _to_num(m.group(1))
        if val is not None:
            spec["voltage_v"] = val

    m = _RPM_RE.search(s)
    if m:
        val = _to_num(m.group(1))
        if val is not None:
            spec["rpm"] = val

    m = _DESIG_RE.search(s)
    if m and ("bearing" in s or m.group(2)):
        code = int(m.group(1)[-2:])
        spec["designation"] = m.group(1) + (" " + m.group(2).upper() if m.group(2) else "")
        if "bore_mm" not in spec:
            bore = _BEARING_BORE_BY_CODE.get(code, code * 5 if code >= 4 else None)
            if bore is not None:
                spec["bore_mm"] = bore
    return spec


# --------------------------------------------------------------------------- compatibility

def _as_float(v: Any) -> float | None:
    if isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _fmt(v: float) -> str:
    return str(int(v)) if float(v).is_integer() else f"{v:g}"


def spec_compatible(query_spec: dict, part_spec: dict) -> tuple[bool, list[str]]:
    """Compare numeric spec keys present on both sides. Returns (ok, reasons_on_mismatch)."""
    if not isinstance(query_spec, Mapping) or not isinstance(part_spec, Mapping):
        return True, []
    reasons: list[str] = []
    for key, (abs_tol, rel_tol) in _SPEC_TOL.items():
        if key not in query_spec or key not in part_spec:
            continue
        a = _as_float(query_spec[key])
        b = _as_float(part_spec[key])
        if a is None or b is None:
            continue
        tol = max(abs_tol, rel_tol * max(abs(a), abs(b)))
        if abs(a - b) > tol:
            reasons.append(f"{key} mismatch: query {_fmt(a)} vs part {_fmt(b)}")
    return (not reasons), reasons


def _has_spec_overlap(query_spec: Mapping, part_spec: Mapping) -> bool:
    return any(
        key in query_spec and key in part_spec
        and _as_float(query_spec[key]) is not None and _as_float(part_spec[key]) is not None
        for key in _SPEC_TOL
    )


# --------------------------------------------------------------------------- scoring helpers
#
# Scoring works on canonical tokens. Each catalogue name (part number, canonical name,
# aliases) is reduced once to a cached entry; a query is reduced once per call. A name's
# quality is the weighted share of its tokens found in the query (name coverage), scaled by
# the share of the query that the name explains (query coverage). Typos, OCR confusions and
# merged or split tokens are handled by making the query and name tokens comparable.

FUZZY_MIN = 0.8              # token similarity that counts as a typo match
FUZZY_MIN_LEN = 5            # shorter tokens only match exactly (avoids 6205 ~ 6204)
MAX_QUERY_TOKENS = 40        # bounds the work per call on long text
TEXT_WEIGHT = 0.85           # share of the score from textual evidence
SPEC_WEIGHT = 0.15           # share from spec agreement: 1 agrees, 0.5 no overlap, 0 mismatch
MAX_PART_CACHE = 20000
MAX_NEIGHBOR_CACHE = 8192

_CATEGORY_WORDS = frozenset({"bearing", "belt", "sensor", "valve", "motor", "gearbox", "gear", "seal"})
_FILLER_WORDS = frozenset({
    "a", "an", "the", "of", "and", "with", "for", "type", "series", "std", "standard", "set",
    "pcs", "nos", "pair", "three", "phase", "single", "deep", "groove", "ball", "dgbb", "no",
})
_UNIT_WORDS = frozenset({"hp", "kw", "v", "vdc", "vac", "volt", "rpm", "hz", "kg", "pole", "poles", "p"})
_OCR_MAP = str.maketrans({"o": "0", "i": "1", "l": "1", "z": "2", "s": "5", "b": "8"})
_OCR_LETTERS = frozenset("oilzsb")
_OCR_SPECIAL = {"2r5": "2rs", "2r5h": "2rsh"}          # "2RS" read as "2R5" on a photo
_TRIPLET_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)x(\d+(?:\.\d+)?)")
_NUM_TOKEN_RE = re.compile(r"\d+(?:\.\d+)?")
_VOLT_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)(?:vdc|vac|volts?)")
_POLE_TOKEN_RE = re.compile(r"(\d+)p")
# Parenthesised paper-ledger references such as "(ledger p.12 r.7)" are not part of the name.
_MARKUP_RE = re.compile(r"<script\b.*?</script\s*>|<[^>]{1,200}>", re.IGNORECASE | re.DOTALL)
_LEDGER_RE = re.compile(r"\((?=[^()]*(?:ledger|page|\bpg\b|\brow\b|\bp\.\s*\d|\br\.\s*\d))[^()]*\)", re.I)


def _get(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, Mapping):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _as_str_list(v: Any) -> list[str]:
    if v is None:
        return []
    if isinstance(v, str):
        return [v]
    try:
        return [x for x in v if isinstance(x, str)]
    except TypeError:
        return []


def _canon_token(tok: str) -> str:
    m = _VOLT_TOKEN_RE.fullmatch(tok)
    if m:
        return m.group(1) + "v"          # "24vdc" == "24v"
    m = _POLE_TOKEN_RE.fullmatch(tok)
    if m:
        return m.group(1) + "pole"       # "4p" == "4pole"
    return tok


def _canon_tokens(tokens: list[str]) -> list[str]:
    """Join number+unit pairs ("1 hp" -> "1hp") and split "25x40x7" into 25 x 40 x 7."""
    out: list[str] = []
    n = len(tokens)
    i = 0
    while i < n:
        tok = tokens[i]
        if _NUM_TOKEN_RE.fullmatch(tok) and i + 1 < n and tokens[i + 1] in _UNIT_WORDS:
            out.append(_canon_token(tok + tokens[i + 1]))
            i += 2
            continue
        m = _TRIPLET_TOKEN_RE.fullmatch(tok)
        if m:
            out.extend([m.group(1), "x", m.group(2), "x", m.group(3)])
        else:
            out.append(_canon_token(tok))
        i += 1
    return out


def _token_weight(tok: str) -> float:
    if len(tok) <= 1:
        return 0.3
    if tok in _FILLER_WORDS:
        return 0.2
    if tok in _CATEGORY_WORDS:
        return 0.4
    if any(c.isdigit() for c in tok):
        return 1.5                       # designations and sizes identify a part
    return 1.0


def _fuzzy_ok(tok: str) -> bool:
    return len(tok) >= FUZZY_MIN_LEN and tok.isalpha()


def _ocr_alt(tok: str) -> str | None:
    """Digit reading of a token where letters were read for digits (62O5 -> 6205)."""
    if tok in _OCR_SPECIAL:
        return _OCR_SPECIAL[tok]
    if not any(c.isdigit() for c in tok) or not tok.isalnum() or not tok.isascii():
        return None
    letters = {c for c in tok if c.isalpha()}
    if not letters or not letters <= _OCR_LETTERS:
        return None
    alt = tok.translate(_OCR_MAP)
    return alt if alt != tok else None


# Catalogue cache: part id -> (version hash, entries). Entries are plain tuples:
# (kind, tokens, unique tokens, weights, total weight, compact string).
_PART_CACHE: dict[Any, tuple[int, tuple]] = {}
_VOCAB: set[str] = set()
_VOCAB_BY_LEN: dict[int, list[str]] = {}
_NEIGHBOR_CACHE: dict[str, frozenset] = {}


def _build_entries(part: Any) -> tuple:
    pn = normalize(_get(part, "part_number", "") or "")
    texts = [pn]
    seen: set[str] = set()
    for raw in [_get(part, "canonical_name", "")] + _as_str_list(_get(part, "aliases", [])):
        n = normalize(raw or "")
        if n and n not in seen:
            seen.add(n)
            texts.append(n)
    entries = []
    for idx, text in enumerate(texts):
        if not text:
            continue
        toks = _canon_tokens(text.split())
        uniq = tuple(dict.fromkeys(toks))
        if not uniq:
            continue
        weights = tuple(_token_weight(t) for t in uniq)
        compact = "".join(toks) if len(toks) >= 2 else ""
        kind = "pn" if idx == 0 else "name"
        entries.append((kind, tuple(toks), uniq, weights, sum(weights), compact))
    return tuple(entries)


def _version_hash(part: Any) -> int:
    aliases = tuple(_as_str_list(_get(part, "aliases", [])))
    return hash((_get(part, "canonical_name", ""), _get(part, "part_number", ""), aliases))


def _register_vocab(entries: tuple) -> None:
    for entry in entries:
        for tok in entry[2]:
            if _fuzzy_ok(tok) and tok not in _VOCAB:
                _VOCAB.add(tok)
                _VOCAB_BY_LEN.setdefault(len(tok), []).append(tok)
                _NEIGHBOR_CACHE.clear()  # cached neighbour sets no longer cover the vocabulary


def _entries_for(part: Any) -> tuple:
    pid = _get(part, "id", None)
    key = pid if isinstance(pid, (str, int)) else id(part)
    vhash = _version_hash(part)
    hit = _PART_CACHE.get(key)
    if hit is not None and hit[0] == vhash:
        return hit[1]
    entries = _build_entries(part)
    _register_vocab(entries)
    if len(_PART_CACHE) >= MAX_PART_CACHE:
        _PART_CACHE.clear()
    _PART_CACHE[key] = (vhash, entries)
    return entries


def _neighbors(tok: str) -> frozenset:
    hit = _NEIGHBOR_CACHE.get(tok)
    if hit is not None:
        return hit
    out: set[str] = set()
    if _fuzzy_ok(tok):
        sm = difflib.SequenceMatcher(None, "", tok, autojunk=False)   # seq2 fixed to tok
        for length in range(len(tok) - 2, len(tok) + 3):
            for cand in _VOCAB_BY_LEN.get(length, ()):
                if cand == tok:
                    continue
                sm.set_seq1(cand)
                if sm.real_quick_ratio() < FUZZY_MIN or sm.quick_ratio() < FUZZY_MIN:
                    continue
                if sm.ratio() >= FUZZY_MIN:
                    out.add(cand)
    res = frozenset(out)
    if len(_NEIGHBOR_CACHE) >= MAX_NEIGHBOR_CACHE:
        _NEIGHBOR_CACHE.clear()
    _NEIGHBOR_CACHE[tok] = res
    return res


class _Query:
    """Per-call view of the query: token positions with OCR and typo variants."""

    __slots__ = ("toks", "weights", "total", "exact_inv", "fuzzy_inv", "joins")

    def __init__(self, q_norm: str) -> None:
        toks = _canon_tokens(q_norm.split())[:MAX_QUERY_TOKENS]
        self.toks = tuple(toks)
        self.weights = tuple(_token_weight(t) for t in toks)
        self.total = sum(self.weights)
        self.exact_inv: dict[str, set[int]] = {}
        self.fuzzy_inv: dict[str, set[int]] = {}
        for i, tok in enumerate(toks):
            alt = _ocr_alt(tok)
            opts = {tok, alt} if alt else {tok}
            for opt in opts:
                self.exact_inv.setdefault(opt, set()).add(i)
                for nb in _neighbors(opt):
                    self.fuzzy_inv.setdefault(nb, set()).add(i)
        self.joins: dict[str, set[int]] = {}
        for size in (2, 3):
            for i in range(len(toks) - size + 1):
                joined = "".join(toks[i:i + size])
                if len(joined) >= 3:
                    self.joins.setdefault(joined, set()).update(range(i, i + size))


def _entry_quality(entry: tuple, Q: _Query):
    """Return (quality, name_coverage, query_coverage, used_fuzzy) for one catalogue name."""
    _kind, toks, uniq, weights, total, compact = entry
    matched = 0.0
    explained: set[int] = set()
    used_fuzzy = False
    for tok, w in zip(uniq, weights):
        exact = Q.exact_inv.get(tok)
        if exact:
            matched += w
            explained |= exact
            continue
        fuzzy = Q.fuzzy_inv.get(tok)
        if fuzzy:
            matched += w
            explained |= fuzzy
            used_fuzzy = True
    if matched < total and len(compact) >= 3 and compact in Q.joins:
        matched = total                   # "nu 205" in the catalogue, "nu205" in the query
        explained |= Q.joins[compact]
    name_cov = matched / total if total else 0.0
    q_cov = sum(Q.weights[i] for i in explained) / Q.total if Q.total else 0.0
    quality = name_cov * (0.75 + 0.25 * q_cov)
    return quality, name_cov, q_cov, used_fuzzy


def _score_part(part: Any, Q: _Query, q_spec: dict):
    entries = _entries_for(part)
    best = 0.0
    best_info = None
    pn_hit = False
    for entry in entries:
        quality, name_cov, q_cov, fuzzy = _entry_quality(entry, Q)
        if entry[0] == "pn" and name_cov >= 0.999 and not fuzzy:
            pn_hit = True
        if quality > best:
            best = quality
            exact = entry[1] == Q.toks and not fuzzy
            best_info = (name_cov, fuzzy, exact)
    textual = best
    if textual < MIN_TEXT_EVIDENCE:
        return None

    notes: list[str] = []
    if pn_hit:
        notes.append("part number match")
    if best_info is not None:
        name_cov, fuzzy, exact = best_info
        if exact:
            notes.append("exact name or alias match")
        elif name_cov >= 0.999:
            notes.append("name or alias found in query")
        if fuzzy:
            notes.append(f"approximate name match ({textual:.2f})")

    part_spec = _get(part, "spec", None) or {}
    ok, reasons = spec_compatible(q_spec, part_spec)
    if not ok:
        spec_s = 0.0
        notes.extend("spec " + r for r in reasons)
    elif _has_spec_overlap(q_spec, part_spec):
        spec_s = 1.0
        notes.append("spec compatible")
    else:
        spec_s = 0.5

    score = TEXT_WEIGHT * textual + SPEC_WEIGHT * spec_s
    if textual < WEAK_EVIDENCE:
        score = min(score, WEAK_CAP)     # a bare category word or shared filler never outranks a real name
    if not ok:
        score = min(score, SPEC_MISMATCH_CAP)
        notes.append(f"score capped at {SPEC_MISMATCH_CAP} due to spec mismatch")
    score = round(min(1.0, max(0.0, score)), 4)
    return score, notes


# --------------------------------------------------------------------------- public matcher

def match_text(text: str, parts: list) -> list[tuple[object, float, list[str]]]:
    """Rank catalogue parts against free text. Returns up to 5 (part, score 0-1, notes), best first."""
    if not isinstance(text, str) or not text.strip() or not parts:
        return []
    text = _LEDGER_RE.sub(" ", _MARKUP_RE.sub(" ", text[:MAX_QUERY_CHARS]))
    q_norm = normalize(text)
    if not q_norm:
        return []
    q_spec = parse_spec(text)

    try:
        candidates = list(parts)
    except TypeError:
        return []

    Q = _Query(q_norm)
    results: list[tuple[object, float, list[str]]] = []
    for part in candidates:
        try:
            scored = _score_part(part, Q, q_spec)
        except Exception:        # one malformed catalogue row must not break the whole search
            continue
        if scored is not None:
            score, notes = scored
            results.append((part, score, notes or ["weak match"]))

    results.sort(key=lambda r: -r[1])   # stable: ties keep catalogue order
    return results[:TOP_K]


# --------------------------------------------------------------------------- self-test

if __name__ == "__main__":
    from types import SimpleNamespace

    def _p(pid, name, pn, aliases, spec, category):
        return SimpleNamespace(id=pid, canonical_name=name, part_number=pn,
                               aliases=aliases, spec=spec, category=category)

    parts = [
        _p("P-1", "Deep groove ball bearing 6205-2RS", "6205-2RS",
           ["bearing 6205", "6205 bearing", "बेअरिंग 6205", "bering 6205"],
           {"bore_mm": 25, "od_mm": 52, "width_mm": 15}, "bearing"),
        _p("P-2", "Deep groove ball bearing 6305-2Z", "6305-2Z",
           ["bearing 6305", "6305 zz"], {"bore_mm": 25, "od_mm": 62, "width_mm": 17}, "bearing"),
        _p("P-3", "V-belt B-68", "B-68", ["v belt b68", "पट्टा बी 68"],
           {"width_mm": 17}, "belt"),
        _p("P-4", "Proximity sensor M18", "PS-M18", ["sensor m18", "सेन्सर"],
           {"voltage_v": 24}, "sensor"),
    ]

    # normalize
    assert normalize("6205-2RSH") == "6205 2rs", normalize("6205-2RSH")
    assert normalize("Ball Bearing 6205-2Z") == "ball bearing 6205 zz", normalize("Ball Bearing 6205-2Z")
    assert normalize("6205zz") == "6205 zz"
    assert normalize("25 मिमी बेल्ट") == "25mm belt", normalize("25 मिमी बेल्ट")
    assert normalize("25 m.m. brg") == "25mm bearing", normalize("25 m.m. brg")
    assert normalize("") == "" and normalize(None) == "" and normalize("  !!  ") == ""
    assert "bearing" in normalize("बेअरिंग")
    assert normalize("🙂 नमस्ते ²³ ümlaut") is not None

    # parse_spec
    assert parse_spec("") == {} and parse_spec(None) == {}
    s = parse_spec("Bearing 6205 2RS bore 25 OD 52 width 15")
    assert s["bore_mm"] == 25 and s["od_mm"] == 52 and s["width_mm"] == 15, s
    s = parse_spec("25x52x15 mm 230V 1440 rpm")
    assert s == {"bore_mm": 25, "od_mm": 52, "width_mm": 15, "voltage_v": 230, "rpm": 1440}, s
    s = parse_spec("bearing 6205")
    assert s["bore_mm"] == 25 and s["designation"] == "6205", s
    assert parse_spec("10 v belt") == {}, parse_spec("10 v belt")
    assert parse_spec("25*52*15")["od_mm"] == 52

    # spec_compatible
    ok, reasons = spec_compatible({"bore_mm": 25}, {"bore_mm": 30})
    assert not ok and reasons and "bore_mm" in reasons[0], reasons
    assert spec_compatible({"bore_mm": 25}, {"bore_mm": 25.2}) == (True, [])
    assert spec_compatible({}, {"bore_mm": 30}) == (True, [])
    assert spec_compatible(None, None) == (True, [])

    # match_text
    res = match_text("6205 2RS bearing", parts)
    assert res and res[0][0].id == "P-1" and res[0][1] > 0.7, res
    res = match_text("बेअरिंग 6205", parts)
    assert res and res[0][0].id == "P-1", res
    res = match_text("bering 6205 bore 30", parts)
    assert res and res[0][0].id == "P-1" and res[0][1] <= SPEC_MISMATCH_CAP, res
    assert any("spec bore_mm mismatch" in n for n in res[0][2]), res[0][2]
    res = match_text("pattaa B68", parts)
    assert res and res[0][0].id == "P-3", res
    res = match_text("sensor m18", parts)
    assert res and res[0][0].id == "P-4", res

    assert match_text("", parts) == []
    assert match_text("   ", parts) == []
    assert match_text(None, parts) == []
    assert match_text("bearing", []) == []
    assert match_text("bearing", None) == []
    assert len(match_text("bearing " * 300, parts)) <= TOP_K
    assert match_text("x" * 2000, parts) == [] or True   # must not raise
    assert match_text("🙂 नमस्ते ²³ ümlaut", parts) is not None
    bad = [object(), SimpleNamespace(id="X", canonical_name=None, aliases=5, spec="no")]
    assert match_text("bearing 6205", bad) == []
    assert len(match_text("bearing", parts)) <= TOP_K

    print("matcher self-test OK")
