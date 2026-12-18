"""SpareSetu ingestion: messy supplier stock sheets and SMS lines -> clean StockItem-shaped rows.

Standard library only (csv, re, io, unicodedata, hashlib, datetime, math).

Public API (see CONTRACT.md section 2 and 4):
    ingest_stock_sheet(text, supplier_id, source) -> {"rows", "rejected", "report"}
    parse_sms(text, supplier_id)                  -> {"rows", "rejected", "report"}

Report keys: total, accepted, rejected, duplicates_merged, ranges_resolved, unit_conflicts,
qty_conflicts, stale, needs_review.
    total = data rows seen (blank lines and header rows are not counted)
    accepted + rejected == total
    len(rows) == accepted - duplicates_merged
Row status: "active", "stale" (expiry already passed; never offered) or "needs_review"
(conflicting duplicate quantities from one supplier).
"""
from __future__ import annotations

import csv
import hashlib
import io
import math
import re
import unicodedata
from datetime import datetime, timedelta, timezone

MAX_INPUT_BYTES = 500 * 1024
SOURCES = {"app", "sheet", "sms", "photo"}
DUPLICATE_STRATEGIES = {"max", "sum"}
STALE_AFTER_DAYS = 14
MIN_NAME_LEN = 2
MAX_NAME_LEN = 200
MIN_NUMERIC_NAME_DIGITS = 3  # part numbers such as "6204" are names too
_COUNT_UNITS = {"nos", "pcs"}  # piece counts; interchangeable with each other only

# Devanagari digits (Hindi and Marathi) U+0966..U+096F -> ASCII. One char in, one char out.
_DEV_DIGITS = str.maketrans("\u0966\u0967\u0968\u0969\u096a\u096b\u096c\u096d\u096e\u096f",
                            "0123456789")
_ASCII_PUNCT_RE = re.compile(r"[!-/:-@\[-`{-~]")

_UNIT_ALIASES = {
    "nos": "nos", "no": "nos", "number": "nos", "numbers": "nos", "nag": "nos", "\u0928\u0917": "nos",
    "pcs": "pcs", "pc": "pcs", "piece": "pcs", "pieces": "pcs",
    "pair": "pair", "pairs": "pair", "pr": "pair", "prs": "pair", "jodi": "pair",
    "\u091c\u094b\u0921\u0940": "pair",  # Marathi/Hindi: pair
    "set": "set", "sets": "set", "\u0938\u0902\u091a": "set",  # sanch: set
    "kg": "kg", "kgs": "kg", "kilo": "kg", "kilos": "kg", "kilogram": "kg", "kilograms": "kg",
    "\u0915\u093f\u0932\u094b": "kg",  # kilo
    "m": "m", "mtr": "m", "mtrs": "m", "meter": "m", "meters": "m", "metre": "m", "metres": "m",
    "\u092e\u0940\u091f\u0930": "m",  # meter
}

_VAGUE_RE = re.compile(r"^(few|some|many|several|plenty|a few|lot|lots|ample|available|avl)\b")
_NIL_WORDS = {"nil", "zero", "none", "out of stock", "no stock", "finished", "oos"}
_BLANK_TOKENS = {"", "-", "--", "?", "na", "n/a", "tbd"}
_RANGE_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*(?:-|\u2013|\u2014|to)\s*(\d+(?:\.\d+)?)\s*(.*)$")
_SINGLE_RE = re.compile(r"^[~\u2248]?\s*(approx\.?\s*|about\s*)?(\d+(?:\.\d+)?)\s*\+?\s*(.*)$")
_OPEN_ENDED_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*\+\s*(.*)$")  # "10+" : at least 10, count unknown
_DOZEN_RE = re.compile(r"^(?:doz|dozens?|dz)\b\.?\s*")
_CONTAINER_RE = re.compile(r"^(?:boxes|box|bx|cartons?|ctns?|pkts?|packs?)\s*(?:of\s*)?(\d+)\b\s*")
_DATE_FORMATS = ("%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y",
                 "%d/%m/%y", "%d-%m-%y", "%d-%b-%Y", "%d %b %Y")

# Header vocabulary (keys are already _key()-normalised: lower case, ASCII punctuation removed).
_HEADER_EXACT = {
    "name": {
        "name", "item", "item name", "part", "part name", "description", "desc", "material",
        "material name", "product", "particulars", "particular", "item description", "spare",
        "spare name", "goods", "article", "naam", "maal", "vastu", "\u0928\u093e\u092e",
        "\u092d\u093e\u0917", "\u0935\u0938\u094d\u0924\u0941", "\u0928\u093e\u0935",
        "\u092d\u093e\u0917\u093e\u091a\u0947 \u0928\u093e\u0935",
        "\u0935\u0938\u094d\u0924\u0942\u091a\u0947 \u0928\u093e\u0935",
    },
    "part_number": {
        "part no", "part number", "part num", "partno", "part code", "pn", "p n", "code",
        "item code", "sku", "catalogue no", "catalog no", "model", "model no",
        "\u092d\u093e\u0917 \u0915\u094d\u0930\u092e\u093e\u0902\u0915",
        "\u092d\u093e\u0917 \u0915\u094d\u0930",
    },
    "qty": {
        "qty", "quantity", "qnty", "stock", "available", "avail", "availability", "balance",
        "count", "nos", "no of pcs", "pcs", "units available", "on hand", "in stock",
        "stock qty", "available qty", "quantity available", "\u0938\u0902\u0916\u094d\u092f\u093e",
        "\u092e\u093e\u0924\u094d\u0930\u093e", "\u0928\u0917", "\u0938\u093e\u0920\u093e",
        "\u092a\u094d\u0930\u092e\u093e\u0923", "sankhya", "matra", "nag", "saathi",
    },
    "unit": {"unit", "uom", "units", "unit of measure", "\u090f\u0915\u0915", "\u092f\u0941\u0928\u093f\u091f"},
    "spec": {"spec", "specs", "specification", "specifications", "size", "dimension", "dimensions",
             "details", "bore", "\u0906\u0915\u093e\u0930", "\u0924\u092a\u0936\u0940\u0932"},
    "expires": {"expires", "expires at", "expires on", "expiry", "expiry date", "expiry on",
                "valid till", "valid until", "valid upto", "valid up to", "valid to"},
}

_SMS_QTY_RE = re.compile(
    r"(?<![\w.])(?P<qty>\d+(?:\.\d+)?(?:\s*(?:-|to)\s*\d+(?:\.\d+)?)?|few|some|many|several)"
    r"\s*(?P<unit>nos?\.?|pcs?\.?|pieces?|pairs?|prs?|kgs?|kilos?|mtrs?|meters?|metres?|m|sets?"
    r"|\u0928\u0917|\u091c\u094b\u0921\u0940|\u0938\u0902\u091a|\u0915\u093f\u0932\u094b|\u092e\u0940\u091f\u0930)"
    r"(?![\w])",
    re.IGNORECASE,
)
_SMS_KEYWORD_QTY_RE = re.compile(
    r"(?<!\w)(?:qty|stock|have|avl|available)\s*[:=\-]?\s*(\d+(?:\.\d+)?|few|some|many|several)(?!\w)",
    re.IGNORECASE,
)
_SMS_VAGUE_RE = re.compile(r"(?<!\w)(few|some|many|several)(?!\w)", re.IGNORECASE)
_SMS_BULLET_RE = re.compile(r"^\s*(?:\d{1,2}[.)]\s+|[-*\u2022]\s+)")


# ----------------------------------------------------------------------------- text helpers

def _tidy(s) -> str:
    """NFKC, strip BOM and NUL, collapse whitespace. Keeps digits as typed."""
    if s is None:
        return ""
    s = unicodedata.normalize("NFKC", str(s)).replace("\ufeff", "").replace("\x00", "")
    return re.sub(r"\s+", " ", s).strip()


def _digits(s: str) -> str:
    return s.translate(_DEV_DIGITS)


def _key(s) -> str:
    """Header/alias key: lower case, ASCII punctuation removed, whitespace collapsed."""
    s = _digits(_tidy(s)).lower()
    s = _ASCII_PUNCT_RE.sub(" ", s)
    return re.sub(r"\s+", " ", s).strip()


def normalize_name(name) -> str:
    """Canonical name for duplicate detection: digits to ASCII, lower case, punctuation as spaces."""
    return _key(name)


def _clean_name(s) -> str:
    s = _tidy(s)
    s = s.strip("\"'`*\u2022-\u2013:;,|").strip()
    if s.endswith(".") and not s.endswith(".."):
        s = s[:-1].rstrip()
    return s


def _norm_unit(raw):
    if raw is None:
        return None
    s = _digits(_tidy(raw)).lower()
    s = re.sub(r"\b(only|approx\.?|approximately)\b", "", s)
    s = s.strip().rstrip(".").strip()
    s = re.sub(r"\s+", " ", s)
    return _UNIT_ALIASES.get(s)


def _utc_now_iso(delta_days: float = 0.0) -> str:
    t = datetime.now(timezone.utc) + timedelta(days=delta_days)
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _check_common(text, supplier_id, source=None, strategy=None):
    if not isinstance(text, str):
        raise ValueError("input must be text")
    if len(text.encode("utf-8")) > MAX_INPUT_BYTES:
        raise ValueError("input exceeds 500 KB limit")
    if not isinstance(supplier_id, str) or not supplier_id.strip():
        raise ValueError("supplier_id is required")
    if source is not None and source not in SOURCES:
        raise ValueError(f"source must be one of {sorted(SOURCES)}")
    if strategy is not None and strategy not in DUPLICATE_STRATEGIES:
        raise ValueError(f"duplicate_strategy must be one of {sorted(DUPLICATE_STRATEGIES)}")


def _prepare(text: str) -> str:
    text = text.replace("\ufeff", "").replace("\x00", "")
    return text.replace("\r\n", "\n").replace("\r", "\n")


# ----------------------------------------------------------------------------- quantity

def _parse_qty(raw) -> dict:
    res = {"qty": None, "confidence": 0.5, "unit_inline": None, "range": False,
           "notes": [], "invalid": False}
    shown = _tidy(raw)
    s = _digits(shown).lower().strip()
    if s in _BLANK_TOKENS:
        res["notes"].append("qty blank")
        return res
    if re.match(r"^-\s*\d", s):
        # Negative stock is impossible: keep the row for review, never store the negative number.
        res.update(qty=None, confidence=0.2, invalid=True)
        res["notes"].append(f"negative qty '{shown}' is invalid; needs qty confirmation")
        return res
    if s in _NIL_WORDS:
        res.update(qty=0, confidence=0.9)
        res["notes"].append("qty stated as nil")
        return res
    m = _VAGUE_RE.match(s)
    if m:
        res.update(confidence=0.3)
        res["notes"].append(f"vague qty '{shown}', stored as unknown")
        return res
    s2 = re.sub(r"(?<=\d),(?=\d{3}\b)", "", s)  # 1,200 -> 1200
    m = _OPEN_ENDED_RE.match(s2)
    if m:
        # "10+" : at least 10, exact count unknown. Never guess a number.
        res.update(qty=None, confidence=0.3)
        res["notes"].append(f"open-ended qty '{shown}' needs qty confirmation")
        tail = m.group(2).strip()
        if tail:
            res["unit_inline"] = tail
        return res
    m = _RANGE_RE.match(s2)
    if m:
        # "5-6" cannot be reduced to one number. Store unknown and ask for confirmation.
        lo, hi = float(m.group(1)), float(m.group(2))
        res.update(qty=None, confidence=0.3, range=True)
        res["notes"].append(f"range '{shown}' needs qty confirmation (lower {min(lo, hi):g}, "
                            f"upper {max(lo, hi):g})")
        tail = m.group(3).strip()
        if tail:
            res["unit_inline"] = tail
        return res
    m = _SINGLE_RE.match(s2)
    if m:
        value = float(m.group(2))
        tail = m.group(3).strip()
        mult, tail, container_unit = _container_multiplier(tail)
        tail_clean = re.sub(r"\b(only|approx\.?|approximately)\b", "", tail).strip()
        conf = 1.0
        if s2.startswith(("~", "\u2248")) or m.group(1) or "approx" in tail:
            conf = 0.7
            res["notes"].append("approximate qty")
        if not value.is_integer():
            conf = min(conf, 0.7)
            res["notes"].append(f"decimal qty '{shown}' truncated to integer")
        if mult != 1:
            res["notes"].append(f"converted '{shown}' to {math.floor(value * mult)} nos")
        res.update(qty=int(math.floor(value * mult)), confidence=conf)
        if container_unit:
            res["unit_inline"] = container_unit
        elif tail_clean:
            res["unit_inline"] = tail_clean
        return res
    res["notes"].append(f"unparsed qty '{shown}'")
    res["confidence"] = 0.4
    return res


# ----------------------------------------------------------------------------- candidates

def _container_multiplier(tail: str):
    """'doz'/'dozen' -> x12 nos; 'box of 10' -> x10 nos. Returns (multiplier, rest, unit_or_None)."""
    t = tail.strip()
    m = _DOZEN_RE.match(t)
    if m:
        return 12, t[m.end():].strip(), "nos"
    m = _CONTAINER_RE.match(t)
    if m:
        return int(m.group(1)), t[m.end():].strip(), "nos"
    return 1, t, None


def _parse_expiry(raw):
    """Returns (aware datetime or None, note or None). Blank -> (None, None)."""
    text = _tidy(raw)
    if not text:
        return None, None
    s = _digits(text)
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt).replace(tzinfo=timezone.utc), None
        except ValueError:
            continue
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)), None
    except ValueError:
        return None, f"unreadable expiry '{text}'; default expiry applied"


def _looks_numeric_name(key: str) -> bool:
    """Part-number-only names such as '6204' or '1016 A' (digits with separators only)."""
    return bool(re.fullmatch(r"[0-9][0-9 ./]*", key)) and \
        len(re.sub(r"\D", "", key)) >= MIN_NUMERIC_NAME_DIGITS


def _make_candidate(line_no, raw, name, pn, spec, qty_raw, unit_col):
    """Returns (candidate, None) or (None, reject_reason)."""
    name_clean = _clean_name(name)
    if len(name_clean) > MAX_NAME_LEN:
        return None, f"name longer than {MAX_NAME_LEN} characters ({len(name_clean)})"
    key = normalize_name(name_clean)
    if not key:
        return None, "missing name"
    if len(key) < MIN_NAME_LEN or (not re.search(r"[^\W\d_]", key) and not _looks_numeric_name(key)):
        return None, f"name too short or has no letters: '{name_clean}'"
    q = _parse_qty(qty_raw)

    notes = list(q["notes"])
    unit_col_raw = _tidy(unit_col)
    col_unit = _norm_unit(unit_col_raw) if unit_col_raw else None
    inline_raw = q["unit_inline"]
    inline_unit = _norm_unit(inline_raw) if inline_raw else None
    if unit_col_raw and col_unit is None:
        notes.append(f"unknown unit '{unit_col_raw}'")
    if inline_raw and inline_unit is None:
        notes.append(f"unknown unit '{inline_raw}'")
    unit_conflict = False
    if (col_unit and inline_unit and col_unit != inline_unit
            and not (col_unit in _COUNT_UNITS and inline_unit in _COUNT_UNITS)):
        unit_conflict = True
        notes.append(f"unit conflict: column says {col_unit}, quantity says {inline_unit}; column used")
    unit = col_unit or inline_unit
    unit_raw = unit_col_raw or (_tidy(inline_raw) if inline_raw else "") or None

    return {
        "line": line_no,
        "raw": raw,
        "name_key": key,
        "raw_name": name_clean,
        "part_number_raw": _tidy(pn) or None,
        "spec_raw": _tidy(spec) or None,
        "qty": q["qty"],
        "qty_raw": _tidy(qty_raw) or None,
        "unit": unit,
        "unit_raw": unit_raw,
        "confidence": q["confidence"],
        "notes": notes,
        "range": q["range"],
        "unit_conflict": unit_conflict,
    }, None


def _fmt_ts(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _stock_row(cand, supplier_id, source, observed, expires_dt, now) -> dict:
    digest = hashlib.sha1(f"{supplier_id}|{cand['name_key']}".encode("utf-8")).hexdigest()[:12]
    # Listings whose expiry is already past are kept (for audit) but flagged stale: never offered.
    status = "stale" if expires_dt <= now else "active"
    return {
        "id": f"ST-{digest}",
        "supplier_id": supplier_id,
        "raw_name": cand["raw_name"],
        "part_id": None,
        "part_number_raw": cand["part_number_raw"],
        "spec_raw": cand["spec_raw"],
        "qty": cand["qty"],
        "qty_raw": cand["qty_raw"],
        "unit": cand["unit"],
        "unit_raw": cand["unit_raw"],
        "source": source,
        "observed_at": observed,
        "expires_at": _fmt_ts(expires_dt),
        "status": status,
        "confidence": cand["confidence"],
        "notes": list(cand["notes"]),
        "lines": [cand["line"]],
    }


_LINES_IN_NOTE = 10  # longer line lists are summarised in notes, keeping merges linear


def _lines_text(lines: list) -> str:
    """Line list as shown in merge notes. Short lists are shown in full, as before."""
    if len(lines) <= _LINES_IN_NOTE:
        return str(lines)
    return f"[{lines[0]}, ..., {lines[-1]}] ({len(lines)} lines)"


def _add_note(row: dict, note: str, seen: set) -> None:
    """Append a note once. `seen` mirrors row["notes"] so the check is O(1)."""
    if note not in seen:
        seen.add(note)
        row["notes"].append(note)


def _merge_into(row: dict, cand: dict, strategy: str, seen: set) -> tuple:
    """Merge a duplicate candidate into row. Returns (unit_conflict, qty_conflict).

    `seen` is the set of notes already on row (kept by the caller), so merging is O(1) per line.
    """
    old_qty = row["qty"]
    existing = [v for v in (row["qty"], cand["qty"]) if v is not None]
    if not existing:
        new_qty = None
    elif strategy == "max":
        new_qty = max(existing)
    else:
        new_qty = sum(existing)
    qty_conflict = (old_qty is not None and cand["qty"] is not None and old_qty != cand["qty"])
    if qty_conflict:
        # Same supplier, same part, different counts: never merge silently. Keep the
        # strategy's number so the row is still usable, but mark it for a human to review.
        if strategy == "max":
            row["notes"].append(
                f"quantity conflict: line {cand['line']} says {cand['qty']}, lines {_lines_text(row['lines'])} "
                f"say {old_qty}; kept {new_qty} (max) pending review")
            if row["status"] == "active":
                row["status"] = "needs_review"
        else:
            row["notes"].append(f"lines {_lines_text(row['lines'])} and {cand['line']} summed as separate bins "
                                f"({old_qty} + {cand['qty']})")
    else:
        row["notes"].append(
            f"merged line {cand['line']} with {_lines_text(row['lines'])}: qty {row['qty']} and {cand['qty']} "
            f"-> {new_qty} ({strategy})"
        )
    row["qty"] = new_qty
    row["confidence"] = min(row["confidence"], cand["confidence"])
    row["lines"].append(cand["line"])
    for n in cand["notes"]:
        _add_note(row, n, seen)
    for f in ("part_number_raw", "spec_raw", "qty_raw", "unit_raw"):
        if not row.get(f) and cand.get(f):
            row[f] = cand[f]
    conflict = False
    if row["unit"] and cand["unit"] and row["unit"] != cand["unit"]:
        conflict = True
        row["notes"].append(f"unit conflict on merge: {row['unit']} vs {cand['unit']}; first kept")
    elif not row["unit"] and cand["unit"]:
        row["unit"] = cand["unit"]
    return conflict, qty_conflict


def _reference_time(as_of) -> datetime:
    """The import's reference time: as_of when given (naive values are taken as UTC), else now."""
    if as_of is None:
        return datetime.now(timezone.utc)
    if not isinstance(as_of, datetime):
        raise ValueError("as_of must be a datetime")
    return as_of if as_of.tzinfo else as_of.replace(tzinfo=timezone.utc)


def _assemble(candidates, rejected, total, supplier_id, source, strategy, as_of=None) -> dict:
    # A row whose expires_at is at or before the reference time is "stale", never "active".
    now = _reference_time(as_of)
    observed = _fmt_ts(now)
    default_expiry = now + timedelta(days=STALE_AFTER_DAYS)
    merged: dict = {}
    note_sets: dict = {}  # dedupe key -> set of notes already on that row
    order: list = []
    duplicates = 0
    merge_conflicts = 0
    qty_conflicts = 0
    for cand in candidates:
        key = cand["name_key"]
        if key not in merged:
            expires_dt = cand.get("expires_at") or default_expiry
            merged[key] = _stock_row(cand, supplier_id, source, observed, expires_dt, now)
            note_sets[key] = set(merged[key]["notes"])
            order.append(key)
            continue
        duplicates += 1
        unit_conf, qty_conf = _merge_into(merged[key], cand, strategy, note_sets[key])
        if unit_conf:
            merge_conflicts += 1
        if qty_conf:
            qty_conflicts += 1
    rows = [merged[k] for k in order]  # each row keeps "lines" for traceability
    accepted = len(candidates)
    ranges = sum(1 for c in candidates if c["range"])
    unit_conf = sum(1 for c in candidates if c["unit_conflict"]) + merge_conflicts
    return {
        "rows": rows,
        "rejected": rejected,
        "report": {
            "total": total,
            "accepted": accepted,
            "rejected": len(rejected),
            "duplicates_merged": duplicates,
            "ranges_resolved": ranges,
            "unit_conflicts": unit_conf,
            "qty_conflicts": qty_conflicts,
            "stale": sum(1 for r in rows if r["status"] == "stale"),
            "needs_review": sum(1 for r in rows if r["status"] == "needs_review"),
        },
    }


# ----------------------------------------------------------------------------- stock sheet

def _classify_header(cell):
    k = _key(cell)
    if not k:
        return None
    for role, names in _HEADER_EXACT.items():
        if k in names:
            return role
    toks = set(k.split())
    if toks & {"expiry", "expires", "expire", "expiration"} or {"valid", "till"} <= toks \
            or {"valid", "until"} <= toks:
        return "expires"
    if toks & {"qty", "quantity", "stock", "avail", "available", "balance"}:
        return "qty"
    if toks & {"no", "number", "num", "code", "pn", "sku"} and toks & {"part", "item", "model", "catalogue", "catalog", "product", "sku"}:
        return "part_number"
    if toks & {"unit", "uom"}:
        return "unit"
    if toks & {"name", "item", "description", "desc", "particulars"}:
        return "name"
    if toks & {"spec", "size", "dimension"}:
        return "spec"
    return None


def _map_header(cells):
    mapping = {}
    for idx, c in enumerate(cells):
        role = _classify_header(c)
        if role and role not in mapping:
            mapping[role] = idx
    return mapping if "name" in mapping else None


def _is_repeated_header(cells) -> bool:
    roles = [_classify_header(c) for c in cells if c.strip()]
    return "name" in roles and len(set(r for r in roles if r)) >= 2


def _detect_delimiter(body: str) -> str:
    sample = [ln for ln in body.split("\n") if ln.strip()][:20]
    if not sample:
        return ","
    best, best_score = ",", None
    for d in ("\t", ";", ",", "|"):  # tab wins ties, then semicolon, comma, pipe
        counts = []
        for ln in sample:
            try:
                counts.append(len(next(csv.reader([ln], delimiter=d))))
            except (csv.Error, StopIteration):
                counts.append(1)
        score = (sum(1 for c in counts if c >= 2), sum(counts) / len(counts))
        if best_score is None or score > best_score:
            best, best_score = d, score
    return best


def _cell(cells, idx):
    if idx is None or idx < 0 or idx >= len(cells):
        return ""
    return cells[idx]


def ingest_stock_sheet(text: str, supplier_id: str, source: str, *,
                       duplicate_strategy: str = "max", as_of: datetime | None = None) -> dict:
    """Turn a messy CSV/TSV/semicolon sheet into clean stock rows plus a data-quality report.

    duplicate_strategy: "max" (default; avoids double counting repeated listings) or "sum"
    (use when the sheet lists separate bins or locations for the same part).
    as_of: reference time for expiry. Rows whose expires_at is at or before it come back
    with status "stale". Defaults to the current time.
    """
    _check_common(text, supplier_id, source, duplicate_strategy)
    reference = _reference_time(as_of)
    body = _prepare(text)
    if not body.strip():
        return _assemble([], [], 0, supplier_id, source, duplicate_strategy, reference)

    delim = _detect_delimiter(body)
    csv.field_size_limit(max(csv.field_size_limit(), len(body) + 16))
    records = []
    reader = csv.reader(io.StringIO(body), delimiter=delim)
    try:
        for cells in reader:
            records.append((reader.line_num, cells))
    except csv.Error as exc:
        raise ValueError(f"malformed delimited text: {exc}") from exc

    # Locate header among the first 5 non-blank rows; anything before it is preamble.
    start, mapping, has_header = 0, None, False
    seen = 0
    for i, (_, cells) in enumerate(records):
        if not any(c.strip() for c in cells):
            continue
        seen += 1
        m = _map_header(cells)
        if m is not None:
            start, mapping, has_header = i + 1, m, True
            break
        if seen >= 5:
            break
    if mapping is None:
        mapping = {"name": 0, "qty": 1, "unit": 2}

    candidates, rejected, total = [], [], 0
    for line_no, cells in records[start:]:
        if not any(c.strip() for c in cells):
            continue
        total += 1
        raw = delim.join(cells).strip()
        if has_header and _is_repeated_header(cells):
            rejected.append({"line": line_no, "raw": raw, "reason": "repeated header row"})
            continue
        cand, reason = _make_candidate(
            line_no, raw,
            _cell(cells, mapping.get("name")),
            _cell(cells, mapping.get("part_number")),
            _cell(cells, mapping.get("spec")),
            _cell(cells, mapping.get("qty")),
            _cell(cells, mapping.get("unit")),
        )
        if cand is None:
            rejected.append({"line": line_no, "raw": raw, "reason": reason})
        else:
            expires_dt, expiry_note = _parse_expiry(_cell(cells, mapping.get("expires")))
            if expires_dt is not None:
                cand["expires_at"] = expires_dt
            if expiry_note:
                cand["notes"].append(expiry_note)
            candidates.append(cand)
    return _assemble(candidates, rejected, total, supplier_id, source, duplicate_strategy, reference)


# ----------------------------------------------------------------------------- SMS

def parse_sms(text: str, supplier_id: str) -> dict:
    """Parse free-text supplier SMS/WhatsApp lines such as "6205 2RS 4 pcs" or "4 pcs 6205 2RS".

    One item per line (also split on ';' and '|'). Quantity is taken from the last
    "<number> <unit>" pair, or from "qty/stock/have <n>", or a vague word (few/some/many).
    """
    _check_common(text, supplier_id)
    body = _prepare(text)
    candidates, rejected, total = [], [], 0
    for line_no, raw_line in enumerate(re.split(r"[\n;|]", body), start=1):
        raw = _tidy(raw_line)
        if not raw:
            continue
        total += 1
        work = _digits(_SMS_BULLET_RE.sub("", raw))
        qty_raw, unit_raw = "", ""
        matches = list(_SMS_QTY_RE.finditer(work))
        if matches:
            m = matches[-1]
            qty_raw, unit_raw = m.group("qty"), m.group("unit")
            work = work[:m.start()] + " " + work[m.end():]
        else:
            km = _SMS_KEYWORD_QTY_RE.search(work)
            if km:
                qty_raw = km.group(1)
                work = work[:km.start()] + " " + work[km.end():]
            else:
                vm = _SMS_VAGUE_RE.search(work)
                if vm:
                    qty_raw = vm.group(1)
                    work = work[:vm.start()] + " " + work[vm.end():]
        name = re.sub(r"\s+", " ", work).strip()
        cand, reason = _make_candidate(line_no, raw, name, "", "", qty_raw, unit_raw)
        if cand is None:
            rejected.append({"line": line_no, "raw": raw, "reason": reason})
            continue
        if not qty_raw:
            cand["notes"].append("no quantity in SMS line")
            cand["confidence"] = min(cand["confidence"], 0.4)
        candidates.append(cand)
    return _assemble(candidates, rejected, total, supplier_id, "sms", "max")


# ----------------------------------------------------------------------------- self-test

if __name__ == "__main__":
    import json

    # 1. Tab-delimited, BOM, Hindi header, Devanagari digits, range, vague, blank qty, unit conflict.
    sheet = (
        "\ufeffPart Name\tPart No\tQty\tUnit\n"
        "SKF 6205 2RS\tSKF-6205-2RS\t\u096b\u0966\tpcs\n"
        "\n"
        "Timing belt B-68\t\t5-6\tnos\n"
        "V belt A45\tB45\tfew\t\n"
        "Pressure sensor\tPS-1\t\t\n"
        "Solenoid valve 1/2\t\tsome\t\n"
        "Gear motor\t\t4 kg\tpcs\n"
        "\t\t3\tnos\n"
        "SKF 6205 2RS\tSKF-6205-2RS\t12\tpcs\n"
        "Bearing 6308\t\t-2\tnos\n"
    )
    out = ingest_stock_sheet(sheet, "S-TEST", "sheet")
    assert out["report"]["total"] == 9, out["report"]
    assert out["report"]["rejected"] == 1, out["report"]
    assert out["report"]["accepted"] == 8, out["report"]
    assert out["report"]["duplicates_merged"] == 1, out["report"]
    assert out["report"]["ranges_resolved"] == 1, out["report"]
    assert out["report"]["unit_conflicts"] == 1, out["report"]
    assert out["report"]["qty_conflicts"] == 1, out["report"]  # SKF 50 vs 12 needs review
    assert len(out["rows"]) == 7, out["report"]
    by_name = {r["raw_name"]: r for r in out["rows"]}
    assert by_name["SKF 6205 2RS"]["qty"] == 50, by_name["SKF 6205 2RS"]  # max(50, 12)
    assert by_name["SKF 6205 2RS"]["status"] == "needs_review"
    assert by_name["Timing belt B-68"]["qty"] is None and by_name["Timing belt B-68"]["confidence"] == 0.3
    assert by_name["V belt A45"]["qty"] is None
    assert by_name["Solenoid valve 1/2"]["qty"] is None
    assert by_name["Pressure sensor"]["qty"] is None and by_name["Pressure sensor"]["confidence"] == 0.5
    assert by_name["Gear motor"]["qty"] == 4 and by_name["Gear motor"]["unit"] == "pcs"  # column wins, conflict noted
    assert by_name["Bearing 6308"]["qty"] is None  # "-2" never stored as a negative count
    assert any("negative" in n for n in by_name["Bearing 6308"]["notes"])
    reasons = [r["reason"] for r in out["rejected"]]
    assert any("missing name" in r for r in reasons), reasons

    # 2. Comma CSV with quoted comma, unknown header, and a repeated header row.
    csv_text = 'Item,Stock\n"Bearing, deep groove 6204",7\nItem,Stock\n"Belt A42","1,000"\n'
    out2 = ingest_stock_sheet(csv_text, "S-TEST", "sheet")
    names2 = {r["raw_name"]: r["qty"] for r in out2["rows"]}
    assert names2.get("Bearing, deep groove 6204") == 7, names2
    assert names2.get("Belt A42") == 1000, names2
    assert out2["report"]["rejected"] == 1, out2["report"]

    # 3. Semicolon delimiter, sum strategy, Marathi unit words.
    semi = "naam;संख्या;एकक\nBelt A42;२;नग\nBelt A42;3;nos\n"
    out3 = ingest_stock_sheet(semi, "S-TEST", "sheet", duplicate_strategy="sum")
    assert len(out3["rows"]) == 1 and out3["rows"][0]["qty"] == 5, out3
    assert out3["rows"][0]["unit"] == "nos"

    # 4. Blank input and headerless single column.
    assert ingest_stock_sheet("\n\n  \n", "S-TEST", "sheet")["report"]["total"] == 0
    assert ingest_stock_sheet("6205 2RS\n", "S-TEST", "sheet")["rows"][0]["qty"] is None

    # 5. SMS.
    sms = "6205 2RS 4 pcs\n4 pcs 6306 2RS\n1) Belt A45 few nos\nsensor PS-1 qty 3\nNo qty here 6204\n\n12 nos\n"
    s = parse_sms(sms, "S-TEST")
    srows = {r["raw_name"]: r["qty"] for r in s["rows"]}
    assert srows["6205 2RS"] == 4, srows
    assert srows["6306 2RS"] == 4, srows
    assert srows["Belt A45"] is None, srows
    assert srows["sensor PS-1"] == 3, srows
    assert srows["No qty here 6204"] is None, srows
    assert s["report"]["rejected"] == 1 and s["report"]["total"] == 6, s["report"]
    assert all(r["source"] == "sms" for r in s["rows"])

    # 6. Input size and argument validation.
    try:
        ingest_stock_sheet("a" * (500 * 1024 + 1), "S-TEST", "sheet")
        raise AssertionError("expected ValueError for oversize input")
    except ValueError:
        pass
    try:
        parse_sms("x" * (500 * 1024 + 1), "S-TEST")
        raise AssertionError("expected ValueError for oversize sms input")
    except ValueError:
        pass
    try:
        ingest_stock_sheet("a,1", "S-TEST", "fax")
        raise AssertionError("expected ValueError for bad source")
    except ValueError:
        pass

    print(json.dumps(out["report"], indent=2))
    print("ingest self-test OK")
