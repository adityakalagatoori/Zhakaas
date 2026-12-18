"""Voice and text order parser for Hindi, Marathi and English shop-floor requests.

Turns a sentence such as "chhe nos six-o-five-two-RS bearing chahiye, line band hai" into a
structured draft: part text, quantity, urgency and language. The parser never creates a
request; the response always carries ``created: false`` and the factory confirms the draft.

Endpoint: POST /api/v1/features/voice/parse  body {"text": "..."} (1..500 characters).
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator

try:  # imported as backend.src.features.voice_order
    from backend.src import matcher, security
except ImportError:  # pragma: no cover - fallback when backend/ is the import root
    from src import matcher, security  # type: ignore[no-redef]

MAX_TEXT_CHARS = 500
MAX_QUANTITY = 9999

router = APIRouter(prefix="/api/v1/features/voice")


# --------------------------------------------------------------------------- lexicon

_NUMBER_WORDS: dict[str, int] = {
    # English
    "zero": 0, "oh": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
    "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16, "seventeen": 17,
    "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40,
    "fifty": 50, "hundred": 100,
    # Hindi (romanised)
    "ek": 1, "do": 2, "teen": 3, "char": 4, "chaar": 4, "paanch": 5, "panch": 5,
    "chhe": 6, "che": 6, "chhah": 6, "chhi": 6, "saat": 7, "sat": 7, "aath": 8, "aat": 8,
    "nau": 9, "das": 10, "gyarah": 11, "barah": 12, "terah": 13, "chaudah": 14,
    "pandrah": 15, "solah": 16, "satrah": 17, "atharah": 18, "unnis": 19, "bees": 20,
    "pachchis": 25, "tees": 30, "chalis": 40, "pachaas": 50, "saath": 60, "sattar": 70,
    "assi": 80, "nabbe": 90, "sau": 100,
    # Marathi (romanised)
    "don": 2, "tin": 3, "chaar": 4, "paach": 5, "pach": 5, "sahaa": 6, "saha": 6,
    "dahaa": 10, "daha": 10, "akra": 11, "bara": 12, "tera": 13, "chauda": 14,
    "pandhra": 15, "sola": 16, "satra": 17, "atthara": 18, "vis": 20, "pannas": 50,
    # Devanagari
    "एक": 1, "दो": 2, "दोन": 2, "तीन": 3, "चार": 4, "पांच": 5, "पाँच": 5, "पाच": 5,
    "छह": 6, "छः": 6, "छे": 6, "छै": 6, "छ": 6, "सहा": 6, "सात": 7, "आठ": 8,
    "नौ": 9, "नऊ": 9, "दस": 10, "दहा": 10, "बारह": 12, "बीस": 20, "तीस": 30,
    "सौ": 100, "शंभर": 100,
}
# Words that are also ordinary verbs/particles; only a number when a unit or part noun follows.
_AMBIGUOUS_NUMBERS = {"do", "don", "das", "das", "sat", "tin", "bara", "vis", "ek", "tees", "sola", "teen", "char", "chaar", "सात", "दो"}

_SPELLED_DIGIT = {
    "zero": "0", "oh": "0", "o": "0", "one": "1", "two": "2", "three": "3", "four": "4",
    "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
}
_SPELLED_RUN_RE = re.compile(
    r"(?<![a-z])(?:" + "|".join(_SPELLED_DIGIT) + r")(?:-(?:" + "|".join(_SPELLED_DIGIT) + r")){2,}(?![a-z])"
)

_UNITS = {
    "नग", "नग्", "nos", "no", "nag", "nagh", "pcs", "pc", "pieces", "piece", "set", "sets", "pair",
    "pairs", "jodi", "unit", "units", "qty", "numbers", "number",
}
_PART_NOUNS = {
    "bearing", "belt", "sensor", "valve", "motor", "gearbox", "gear", "seal", "pulley",
    "coupling", "chain", "bush", "bushing", "shaft", "filter", "pump", "hose", "fuse",
    "relay", "contactor", "switch", "cylinder", "spring", "nut", "bolt", "gasket",
    "roller", "brake", "clutch", "bearings", "belts", "sensors", "valves",
    # Devanagari forms of the same nouns
    "बेअरिंग", "बेयरिंग", "बेल्ट", "सेंसर", "सेन्सर", "वाल्व", "व्हॉल्व", "मोटर", "गियर",
    "गिअर", "सील", "पंप", "पम्प", "गियरबॉक्स", "पट्टा",
}

_FILLER = {
    "chahiye", "chahie", "chaiye", "chahiyeh", "mujhe", "mala", "hai", "hain", "he",
    "aahe", "ahe", "aahet", "ahet", "pahije", "pahijet", "pahijey", "lagel", "lagega",
    "karo", "kar", "kara", "karna", "please", "pls", "plz", "order", "ka", "ki", "ke",
    "ko", "se", "bhai", "sir", "saheb", "mein", "madhye", "madhe", "la", "chi", "cha",
    "chya", "line", "machine", "band", "bandh", "bandhh", "is", "are", "need", "want",
    "required", "require", "i", "we", "needed", "mi", "amhala", "amhi", "pahiye",
    "tyala", "tila", "te", "ya", "yaa", "the", "a", "an", "for", "of", "to", "and", "for",
    "with", "from", "gayi", "gaya", "gaye", "ruk", "rukh", "thambla", "thambli",
    "thambal", "nahi", "nahin",
    # Devanagari fillers
    "चाहिए", "चाहिये", "चाहिएं", "है", "हैं", "मुझे", "मला", "पाहिजे", "पाहिजेत", "आहे",
    "आहेत", "कृपया", "द्या", "द्या", "करो", "कर", "लागेल", "हवे", "हवा", "लाइन", "मशीन",
    "बंद", "बँद", "है।",
}

# Urgency phrases. Line-down phrases make the request critical.
_RUK_DEV = r"र[ुू]?क(?:\s*ग(?:ई|यी|या|ये|य))?"
_LINE_DOWN_RE = re.compile(
    r"(?:"
    r"\bline[\s-]*(?:band|bandh|down|stop(?:ped)?|ruk(?:\s+gay\w*)?|thamb\w*|off)\b"
    r"|\bmachine[\s-]*(?:band|bandh|ruk(?:\s+gay\w*)?|stop(?:ped)?|down|break\s*down|breakdown|thamb\w*)\b"
    r"|\bruk\s+gay[ie]\b|\brook\s+gay[ie]\b"
    r"|\bproduction[\s-]*(?:stop|stopped|band|ruk\w*|down)\b"
    r"|\bbreak\s*down\b|\bbreakdown\b"
    r"|\bkaam\s+thamb\w*\b|\bkam\s+band\b"
    r"|\bthamb(?:la|li|le)\b(?:\s+(?:aahe|ahe|hai))?"
    r"|लाइन\s*(?:बंद|बँद|बन्द|ठप|र[ुू]?क(?:\s*ग(?:ई|यी|या|ये|य))?)"
    r"|लाईन\s*(?:बंद|बँद|बन्द|ठप)"
    r"|मशीन\s*(?:बंद|बँद|बन्द|ठप|थांबली|थांबली|थांबलीये|" + _RUK_DEV + r")"
    r"|" + _RUK_DEV + r"\s*गई|" + _RUK_DEV + r"\s*गया|" + _RUK_DEV + r"\s*गयी"
    r"|ठप\s*(?:हो|झाली|झाले)?"
    r"|उत्पादन\s*(?:बंद|ठप)"
    r")"
)
_HIGH_URGENCY_RE = re.compile(
    r"\b(?:urgent\w*|jaldi|jaldee|turant|tatkal|ekdam|abhi|asap|immediately|lavkar|tabadtob|tatkaal)\b"
    r"|तुरंत|तुरत|जल्दी|तात्काळ|लवकर|ताबडतोब"
)

_LANG_MARKERS = {
    "mr": {"pahije", "pahijet", "pahijey", "aahe", "ahe", "aahet", "ahet", "mala", "amhala",
           "amhi", "tabadtob", "lavkar", "thambla", "thambli", "pahiye", "tila", "tyala",
           "पाहिजे", "पाहिजेत", "आहे", "आहेत", "मला", "लवकर", "ताबडतोब"},
    "hi": {"chahiye", "chahie", "chaiye", "hai", "hain", "mujhe", "karo", "gayi", "gaya",
           "turant", "jaldi", "ruk", "kar", "chahiyeh", "tatkal", "ekdam",
           "चाहिए", "चाहिये", "है", "हैं", "मुझे", "तुरंत", "जल्दी"},
}
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")


# --------------------------------------------------------------------------- helpers

def _to_ascii_digits(s: str) -> str:
    out = []
    for ch in s:
        if unicodedata.category(ch) == "Nd":
            d = unicodedata.decimal(ch, None)
            out.append(str(d) if d is not None else " ")
        else:
            out.append(ch)
    return "".join(out)


def _prepare(text: str) -> str:
    s = unicodedata.normalize("NFKC", text)
    s = _to_ascii_digits(s).lower()
    s = s.replace("×", " x ").replace("*", " x ")

    def _collapse(m: re.Match[str]) -> str:
        return "".join(_SPELLED_DIGIT[p] for p in m.group(0).split("-"))

    s = _SPELLED_RUN_RE.sub(_collapse, s)
    return s


def _tokenize(s: str) -> list[str]:
    toks = re.findall(r"[^\s,;:!?()\[\]\"']+", s)
    cleaned = []
    for t in toks:
        t = t.strip(".")
        if t:
            cleaned.append(t)
    return cleaned


def _word_value(tok: str) -> int | None:
    if tok.isdigit():
        return int(tok) if len(tok) <= 4 else None
    return _NUMBER_WORDS.get(tok)


def _detect_language(raw: str, tokens: list[str]) -> str:
    if not _DEVANAGARI_RE.search(raw):
        mr = sum(1 for t in tokens if t in _LANG_MARKERS["mr"])
        hi = sum(1 for t in tokens if t in _LANG_MARKERS["hi"])
        if mr == 0 and hi == 0:
            return "en"
        return "mr" if mr > hi else "hi"
    mr = sum(1 for t in tokens if t in _LANG_MARKERS["mr"])
    hi = sum(1 for t in tokens if t in _LANG_MARKERS["hi"])
    # Devanagari with no markers: Marathi tends to use aahe/pahije-style forms and dental "ला";
    # default to Hindi as the more common shop-floor register.
    if mr == hi:
        return "hi"
    return "mr" if mr > hi else "hi"


def _is_part_noun(tok: str) -> bool:
    if not tok:
        return False
    if tok in _PART_NOUNS:
        return True
    norm = matcher.normalize(tok)
    return norm in _PART_NOUNS


def _find_quantity(tokens: list[str], raw: str) -> tuple[int | None, set[int], bool]:
    """Return (quantity, consumed token indexes, explicit)."""
    m = re.search(r"\b(?:qty|quantity|qnt|nag|sankhya|maatra)\s*[:=\-]?\s*(\d{1,4})\b", raw)
    if m:
        qty = int(m.group(1))
        idxs = {i for i, t in enumerate(tokens) if t in {"qty", "quantity", "qnt", "nag", "sankhya", "maatra"}}
        idxs |= {i for i, t in enumerate(tokens) if t.isdigit() and int(t) == qty}
        return qty, idxs, True

    n = len(tokens)
    for i, tok in enumerate(tokens):
        value = _word_value(tok)
        if value is None:
            continue
        nxt = tokens[i + 1] if i + 1 < n else ""
        nxt2 = tokens[i + 2] if i + 2 < n else ""
        if tok.isdigit():
            # Digits only count as a quantity when a unit word follows; otherwise they are
            # part of a designation such as 6205 or a code such as 2RS.
            if nxt in _UNITS:
                return value, {i, i + 1}, True
            continue
        if tok in _AMBIGUOUS_NUMBERS and not (nxt in _UNITS or _is_part_noun(nxt) or nxt2 in _UNITS):
            continue
        if nxt in _UNITS:
            return value, {i, i + 1}, True
        if _is_part_noun(nxt) or (nxt2 in _UNITS and nxt not in _FILLER):
            return value, {i}, True
        if tok not in _AMBIGUOUS_NUMBERS and nxt and nxt not in _FILLER and not nxt.isdigit():
            return value, {i}, True
    return None, set(), False


# --------------------------------------------------------------------------- core parser

def parse_voice_order(text: str) -> dict[str, Any]:
    """Parse one spoken or typed order. Never raises for string input; never creates a request."""
    raw = text if isinstance(text, str) else ("" if text is None else str(text))
    warnings: list[str] = []
    work = _prepare(raw)

    # Urgency: find phrases and blank them out before extracting the part.
    matched_phrases: list[str] = []
    line_down = False
    for m in _LINE_DOWN_RE.finditer(work):
        matched_phrases.append(m.group(0).strip())
        line_down = True
    urgency = "critical" if line_down else "normal"
    if not line_down:
        hi_match = _HIGH_URGENCY_RE.search(work)
        if hi_match:
            urgency = "high"
            matched_phrases.append(hi_match.group(0))
    body = _LINE_DOWN_RE.sub(" ", work)
    body = _HIGH_URGENCY_RE.sub(" ", body)

    tokens = _tokenize(body)
    language = _detect_language(raw, tokens)

    quantity, qty_idx, explicit_qty = _find_quantity(tokens, body)
    if quantity is not None and (quantity <= 0 or quantity > MAX_QUANTITY):
        warnings.append("quantity_out_of_range")
        quantity = None
        explicit_qty = False
        qty_idx = set()

    # Drop unit words that stand alone after a quantity was taken.
    kept = [t for i, t in enumerate(tokens) if i not in qty_idx]
    filler_free = [t for t in kept if t not in _FILLER and t not in _UNITS]
    # Also drop residual number words that were not used as quantity (e.g. verbs "do").
    part_raw = " ".join(filler_free)
    part_text = matcher.normalize(part_raw)
    part_text = " ".join(t for t in part_text.split() if t not in _FILLER and t not in _UNITS)

    if quantity is None:
        quantity_value = 1
        quantity_source = "default"
        warnings.append("quantity_defaulted_to_1")
    else:
        quantity_value = quantity
        quantity_source = "explicit"

    if not part_text:
        warnings.append("part_not_found")
    elif not any(t in _PART_NOUNS for t in part_text.split()) and not re.search(r"\d{3,}", part_text):
        warnings.append("part_name_unrecognised")

    spec: dict[str, Any] = {}
    if part_text:
        try:
            spec = matcher.parse_spec(part_text)
        except Exception:  # pragma: no cover - matcher is defensive, but never fail the parse
            spec = {}

    confidence = 0.1
    if part_text:
        confidence += 0.4
    if quantity_source == "explicit":
        confidence += 0.2
    if line_down or urgency == "high":
        confidence += 0.1
    if "part_name_unrecognised" not in warnings and part_text:
        confidence += 0.2
    if "quantity_out_of_range" in warnings:
        confidence -= 0.2
    confidence = round(max(0.0, min(1.0, confidence)), 2)

    needs_confirmation = bool(
        not part_text or quantity_source != "explicit" or "part_name_unrecognised" in warnings
        or "quantity_out_of_range" in warnings
    )

    return {
        "language": language,
        "quantity": quantity_value,
        "quantity_source": quantity_source,
        "unit": "nos",
        "part_text": part_text,
        "spec": spec,
        "urgency": urgency,
        "line_down": line_down,
        "matched_phrases": matched_phrases,
        "confidence": confidence,
        "needs_confirmation": needs_confirmation,
        "warnings": warnings,
        "created": False,
        "draft": {
            "part_query": part_text,
            "quantity": quantity_value,
            "unit": "nos",
            "priority": urgency,
            "source": "voice_or_text",
            "status": "draft",
        },
    }


# --------------------------------------------------------------------------- API

class VoiceOrderIn(BaseModel):
    text: str = Field(..., min_length=1, max_length=MAX_TEXT_CHARS)

    @field_validator("text")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("text must not be blank")
        return v


@router.post("/parse")
def parse(body: VoiceOrderIn) -> dict[str, Any]:
    # A phone spoken or typed into the order text must not come back in full.
    return security.scrub(parse_voice_order(body.text))
