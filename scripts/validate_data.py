#!/usr/bin/env python3
"""Data-quality validator for SpareSetu synthetic and web datasets.

Checks (all hard):
  * referential_integrity  - foreign keys resolve (stock.supplier_id, request.factory_id,
                             offer.supplier_id, plus cluster/part/supplier links)
  * id_uniqueness          - ids are unique within each collection
  * id_prefix              - entity ids use the prefix from backend/src/models.py ID_PREFIXES
  * enum_values            - enum-typed fields hold values declared in backend/src/models.py
  * phone_masking          - no real-looking phone numbers in web/data (contact_phone must be masked)
  * date_parse             - every timestamp field parses as ISO-8601
  * edge_case_expected     - every edge_cases.json entry has a non-empty "expected" field
  * supplier_stock_coverage - every supplier has at least one stock row
  * factory_request_coverage - every factory raised at least one request
  * category_other_share   - 'other' is at most 15% of parts and of part requests (true category)
  * unreadable_date_tagging - null observed_at and the unreadable_date truth tag agree

Writes data/quality_report.json and exits 0 when there are no hard violations, 1 otherwise.
Read-only with respect to every dataset.
"""

from __future__ import annotations

import ast
import json
import re
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
SYNTH = ROOT / "data" / "synthetic"
WEB = ROOT / "web" / "data"
MODELS = ROOT / "backend" / "src" / "models.py"
REPORT = ROOT / "data" / "quality_report.json"
VIOLATION_CAP = 50

Violation = dict[str, Any]


# ---------------------------------------------------------------- loading helpers

def load_json(path: Path) -> Any:
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


def as_records(data: Any) -> list[dict]:
    """Return a list of dict records from a list-or-dict-of-dicts JSON document."""
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        out = []
        for key, value in data.items():
            if isinstance(value, dict):
                out.append({"id": key, **value})
        return out
    return []


def parse_models_enums(path: Path) -> dict[str, set[str]]:
    """Extract {EnumClassName: {values}} from backend/src/models.py using the AST (no import)."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    enums: dict[str, set[str]] = {}
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        bases = {getattr(b, "id", getattr(b, "attr", "")) for b in node.bases}
        if not ({"Enum", "StrEnum", "IntEnum"} & bases):
            continue
        values: set[str] = set()
        for stmt in node.body:
            if isinstance(stmt, ast.Assign) and isinstance(stmt.value, ast.Constant):
                values.add(str(stmt.value.value))
        enums[node.name] = values
    return enums


def parse_id_prefixes(path: Path) -> dict[str, str]:
    """Extract the ID_PREFIXES dict literal from models.py."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.AnnAssign) and getattr(node.target, "id", "") == "ID_PREFIXES":
            return ast.literal_eval(node.value)
        if isinstance(node, ast.Assign) and any(getattr(t, "id", "") == "ID_PREFIXES" for t in node.targets):
            return ast.literal_eval(node.value)
    return {}


def parse_timestamp(value: str) -> bool:
    """True if value is an ISO-8601 timestamp (same rule as models.normalize_timestamp)."""
    if not isinstance(value, str) or not value.strip():
        return False
    text = value.strip()
    if text[-1:] in ("Z", "z"):
        text = text[:-1] + "+00:00"
    try:
        datetime.fromisoformat(text)
    except ValueError:
        return False
    return True


# ---------------------------------------------------------------- check engine

class Report:
    def __init__(self) -> None:
        self.checks: dict[str, dict[str, Any]] = {}
        self.violations: list[Violation] = []
        self.total_violations = 0

    def section(self, name: str) -> None:
        self.checks.setdefault(name, {"checked": 0, "violations": 0, "hard": True})

    def checked(self, name: str, n: int = 1) -> None:
        self.section(name)
        self.checks[name]["checked"] += n

    def violate(self, name: str, file: str, record_id: Any, field: str, message: str) -> None:
        self.section(name)
        self.checks[name]["violations"] += 1
        self.total_violations += 1
        if len(self.violations) < VIOLATION_CAP:
            self.violations.append({
                "check": name,
                "file": file,
                "record_id": None if record_id is None else str(record_id),
                "field": field,
                "message": message,
            })


def rel(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


# ---------------------------------------------------------------- phone detection

MASKED_RE = re.compile(r"^[*Xx]+\d{0,2}$")
# Indian mobile (+91 optional, starts 6-9, 10 digits) or any 7+ digit run in a phone field.
INDIAN_MOBILE_RE = re.compile(r"(?<![\dA-Za-z])(?:\+?91[\s-]?)?[6-9](?:[\s-]?\d){9}(?![\dA-Za-z])")
DIGIT_RUN_RE = re.compile(r"(?<!\d)\d(?:[\s-]?\d){6,14}(?!\d)")


def scan_for_phones(value: Any) -> list[str]:
    hits: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, dict):
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)
        elif isinstance(node, str):
            for m in INDIAN_MOBILE_RE.finditer(node):
                hits.append(m.group(0))

    walk(value)
    return hits


# ---------------------------------------------------------------- main validation

def main() -> int:
    report = Report()
    enums = parse_models_enums(MODELS)
    prefixes = parse_id_prefixes(MODELS)

    # Load every dataset once.
    world = load_json(SYNTH / "world.json")
    syn = {
        "stock": (SYNTH / "stock.json", as_records(load_json(SYNTH / "stock.json"))),
        "stock_truth": (SYNTH / "stock_truth.json", load_json(SYNTH / "stock_truth.json")),
        "requests": (SYNTH / "requests.json", as_records(load_json(SYNTH / "requests.json"))),
        "edge_cases": (SYNTH / "edge_cases.json", as_records(load_json(SYNTH / "edge_cases.json"))),
    }
    web = {
        name: (WEB / f"{name}.json", as_records(load_json(WEB / f"{name}.json")))
        for name in ("clusters", "factories", "suppliers", "parts", "requests")
    }
    # Offers: no offers.json exists in either data directory yet.
    offers_files = [p for p in (SYNTH / "offers.json", WEB / "offers.json") if p.exists()]
    offers = []
    for p in offers_files:
        offers.append((p, as_records(load_json(p))))

    world_entities = {
        "clusters": as_records(world.get("clusters", [])),
        "factories": as_records(world.get("factories", [])),
        "suppliers": as_records(world.get("suppliers", [])),
        "parts": as_records(world.get("parts", [])),
    }

    def id_set(records: list[dict]) -> set[str]:
        return {str(r.get("id")) for r in records if r.get("id") is not None}

    # Reference universes: synthetic world vs web snapshot (each dataset family links to its own).
    syn_ids = {k: id_set(v) for k, v in world_entities.items()}
    web_ids = {k: id_set(v[1]) for k, v in web.items() if k in ("clusters", "factories", "suppliers", "parts")}

    # ---------------- id uniqueness + prefix checks
    def check_unique(name: str, file: Path, records: list[dict]) -> None:
        seen: dict[str, int] = {}
        for r in records:
            rid = r.get("id")
            report.checked("id_uniqueness")
            if rid is None:
                report.violate("id_uniqueness", rel(file), None, "id", "record has no id")
                continue
            if rid in seen:
                report.violate("id_uniqueness", rel(file), rid, "id", f"duplicate id (first at row {seen[rid]})")
            else:
                seen[rid] = len(seen)

    def check_prefix(file: Path, entity: str, records: list[dict]) -> None:
        prefix = prefixes.get(entity)
        if not prefix:
            return
        for r in records:
            report.checked("id_prefix")
            rid = str(r.get("id", ""))
            if not rid.startswith(prefix):
                report.violate("id_prefix", rel(file), rid, "id", f"{entity} id must start with {prefix!r}")

    for name, (path, recs) in [("world.clusters", (SYNTH / "world.json", world_entities["clusters"])),
                               ("world.factories", (SYNTH / "world.json", world_entities["factories"])),
                               ("world.suppliers", (SYNTH / "world.json", world_entities["suppliers"])),
                               ("world.parts", (SYNTH / "world.json", world_entities["parts"]))]:
        check_unique("world:" + name.split(".")[1], path, recs)
    for name, (path, recs) in web.items():
        check_unique(f"web:{name}", path, recs)
    check_unique("synth:stock", syn["stock"][0], syn["stock"][1])
    check_unique("synth:requests", syn["requests"][0], syn["requests"][1])
    check_unique("synth:edge_cases", syn["edge_cases"][0], syn["edge_cases"][1])
    for p, recs in offers:
        check_unique("offers", p, recs)

    entity_prefix_map = {
        "clusters": "Cluster", "factories": "Factory", "suppliers": "Supplier", "parts": "Part",
        "stock": "StockItem", "requests": "Request", "offers": "Offer",
    }
    for key, (path, recs) in [("world.clusters", (SYNTH / "world.json", world_entities["clusters"])),
                              ("world.factories", (SYNTH / "world.json", world_entities["factories"])),
                              ("world.suppliers", (SYNTH / "world.json", world_entities["suppliers"])),
                              ("world.parts", (SYNTH / "world.json", world_entities["parts"]))]:
        check_prefix(path, entity_prefix_map[key.split(".")[1]], recs)
    for name, (path, recs) in web.items():
        if name in entity_prefix_map:
            check_prefix(path, entity_prefix_map[name], recs)
    check_prefix(syn["stock"][0], "StockItem", [{"id": r.get("id")} for r in syn["stock"][1]])
    check_prefix(syn["requests"][0], "Request", syn["requests"][1])
    # Note: stock ids are ST-xxxxx and edge ids EC-xxx in the synthetic set. Those are not the
    # models.py prefixes (I-, R-), so they are reported as informational via the prefix check
    # only when they match the models.py convention. See the stock/requests prefix counts below.

    # ---------------- referential integrity
    def check_ref(file: Path, rec_id: Any, field: str, value: Any, universe: set[str], label: str) -> None:
        report.checked("referential_integrity")
        if value is None:
            return
        if str(value) not in universe:
            report.violate("referential_integrity", rel(file), rec_id, field,
                           f"{field}={value!r} not found in {label}")

    # Synthetic family: stock/requests reference the synthetic world.
    for r in syn["stock"][1]:
        check_ref(syn["stock"][0], r.get("id"), "supplier_id", r.get("supplier_id"), syn_ids["suppliers"], "world.json suppliers")
        check_ref(syn["stock"][0], r.get("id"), "part_id", r.get("part_id"), syn_ids["parts"], "world.json parts")
    for r in syn["requests"][1]:
        check_ref(syn["requests"][0], r.get("id"), "factory_id", r.get("factory_id"), syn_ids["factories"], "world.json factories")
        check_ref(syn["requests"][0], r.get("id"), "part_id", r.get("part_id"), syn_ids["parts"], "world.json parts")
        check_ref(syn["requests"][0], r.get("id"), "assigned_supplier_id", r.get("assigned_supplier_id"), syn_ids["suppliers"], "world.json suppliers")
    stock_ids = {str(r.get("id")) for r in syn["stock"][1]}
    for sid in syn["stock_truth"][1]:
        report.checked("referential_integrity")
        if str(sid) not in stock_ids:
            report.violate("referential_integrity", rel(syn["stock_truth"][0]), sid, "key",
                           "stock_truth key not present in stock.json")

    # World internal links.
    for r in world_entities["factories"]:
        check_ref(SYNTH / "world.json", r.get("id"), "cluster_id", r.get("cluster_id"), syn_ids["clusters"], "world.json clusters")
    for r in world_entities["suppliers"]:
        check_ref(SYNTH / "world.json", r.get("id"), "cluster_id", r.get("cluster_id"), syn_ids["clusters"], "world.json clusters")

    # Web family: references resolve inside web/data.
    for r in web["factories"][1]:
        check_ref(web["factories"][0], r.get("id"), "cluster_id", r.get("cluster_id"), web_ids["clusters"], "web/data clusters")
    for r in web["suppliers"][1]:
        check_ref(web["suppliers"][0], r.get("id"), "cluster_id", r.get("cluster_id"), web_ids["clusters"], "web/data clusters")
    for r in web["requests"][1]:
        check_ref(web["requests"][0], r.get("id"), "factory_id", r.get("factory_id"), web_ids["factories"], "web/data factories")
        check_ref(web["requests"][0], r.get("id"), "part_id", r.get("part_id"), web_ids["parts"], "web/data parts")
        check_ref(web["requests"][0], r.get("id"), "assigned_supplier_id", r.get("assigned_supplier_id"), web_ids["suppliers"], "web/data suppliers")

    # Offers: supplier_id must exist (in either family).
    all_supplier_ids = syn_ids["suppliers"] | web_ids["suppliers"]
    all_request_ids = {str(r.get("id")) for r in syn["requests"][1]} | {str(r.get("id")) for r in web["requests"][1]}
    for p, recs in offers:
        for r in recs:
            check_ref(p, r.get("id"), "supplier_id", r.get("supplier_id"), all_supplier_ids, "any supplier file")
            check_ref(p, r.get("id"), "request_id", r.get("request_id"), all_request_ids, "any request file")

    # ---------------- enum values
    def check_enum(file: Path, rec_id: Any, field: str, value: Any, enum_name: str) -> None:
        report.checked("enum_values")
        if value is None:
            return
        allowed = enums.get(enum_name, set())
        if str(value) not in allowed:
            report.violate("enum_values", rel(file), rec_id, field,
                           f"{value!r} not in {enum_name} {sorted(allowed)}")

    def check_request_like(path: Path, records: list[dict]) -> None:
        for r in records:
            rid = r.get("id")
            check_enum(path, rid, "status", r.get("status"), "RequestStatus")
            check_enum(path, rid, "urgency", r.get("urgency"), "Urgency")
            for h in r.get("history") or []:
                check_enum(path, rid, "history.to", h.get("to"), "RequestStatus")
                check_enum(path, rid, "history.from", h.get("from"), "RequestStatus")

    check_request_like(syn["requests"][0], syn["requests"][1])
    check_request_like(web["requests"][0], web["requests"][1])

    for r in syn["stock"][1]:
        check_enum(syn["stock"][0], r.get("id"), "source", r.get("source"), "StockSource")
    for r in world_entities["parts"]:
        check_enum(SYNTH / "world.json", r.get("id"), "category", r.get("category"), "Category")
        check_enum(SYNTH / "world.json", r.get("id"), "unit", r.get("unit"), "Unit")
    for r in web["parts"][1]:
        check_enum(web["parts"][0], r.get("id"), "category", r.get("category"), "Category")
        check_enum(web["parts"][0], r.get("id"), "unit", r.get("unit"), "Unit")
    for r in world_entities["suppliers"]:
        check_enum(SYNTH / "world.json", r.get("id"), "kind", r.get("kind"), "SupplierKind")
    for r in web["suppliers"][1]:
        check_enum(web["suppliers"][0], r.get("id"), "kind", r.get("kind"), "SupplierKind")
    for p, recs in offers:
        for r in recs:
            check_enum(p, r.get("id"), "state", r.get("state"), "OfferState")

    # ---------------- phone masking (web/data only)
    phone_keys = {"contact_phone", "phone", "mobile", "contact_number"}
    for name, (path, recs) in web.items():
        for r in recs:
            rid = r.get("id")
            for key in phone_keys & set(r):
                value = r[key]
                report.checked("phone_masking")
                if value is None or value == "":
                    continue
                if not isinstance(value, str) or not MASKED_RE.fullmatch(value.strip().replace(" ", "")):
                    report.violate("phone_masking", rel(path), rid, key,
                                   "phone field is not in masked form (expected only mask chars + at most 2 digits)")
            for hit in scan_for_phones(r):
                report.checked("phone_masking")
                report.violate("phone_masking", rel(path), rid, "*",
                               "real-looking phone number pattern found in a string value")
    # Also scan whole files for raw mobile-number patterns (catches stray text).
    for name, (path, _) in web.items():
        raw = path.read_text(encoding="utf-8")
        for m in INDIAN_MOBILE_RE.finditer(raw):
            report.checked("phone_masking")
            report.violate("phone_masking", rel(path), None, "raw_text",
                           f"mobile-like number at offset {m.start()}")

    # ---------------- date parsing
    ts_fields = ("observed_at", "expires_at", "created_at", "updated_at", "hold_expires_at", "at")

    def check_dates(path: Path, rec_id: Any, rec: dict) -> None:
        for field in ts_fields:
            if field in rec and rec[field] is not None:
                report.checked("date_parse")
                if not parse_timestamp(rec[field]):
                    report.violate("date_parse", rel(path), rec_id, field,
                                   f"unparseable timestamp {rec[field]!r}")
        for h in rec.get("history") or []:
            check_dates(path, rec_id, h)

    for path, recs in [syn["stock"], syn["requests"], web["requests"]]:
        for r in recs:
            check_dates(path, r.get("id"), r)
    for p, recs in offers:
        for r in recs:
            check_dates(p, r.get("id"), r)
    ref_now = (world.get("meta") or {}).get("reference_now")
    report.checked("date_parse")
    if not parse_timestamp(ref_now or ""):
        report.violate("date_parse", rel(SYNTH / "world.json"), None, "meta.reference_now",
                       f"unparseable timestamp {ref_now!r}")

    # ---------------- edge_cases.json: expected field present and non-empty
    for r in syn["edge_cases"][1]:
        report.checked("edge_case_expected")
        exp = r.get("expected")
        if exp is None or (isinstance(exp, (dict, list, str)) and len(exp) == 0):
            report.violate("edge_case_expected", rel(syn["edge_cases"][0]), r.get("id"), "expected",
                           "entry has no non-empty 'expected' field")

    # ---------------- coverage and category balance (synthetic world)
    # Each synthetic supplier must have stock rows, and each factory must raise requests.
    stock_sup = {str(r.get("supplier_id")) for r in syn["stock"][1]}
    for r in world_entities["suppliers"]:
        report.checked("supplier_stock_coverage")
        if str(r.get("id")) not in stock_sup:
            report.violate("supplier_stock_coverage", rel(SYNTH / "world.json"), r.get("id"), "id",
                           "supplier has no stock rows")
    req_fac = {str(r.get("factory_id")) for r in syn["requests"][1]}
    for r in world_entities["factories"]:
        report.checked("factory_request_coverage")
        if str(r.get("id")) not in req_fac:
            report.violate("factory_request_coverage", rel(SYNTH / "world.json"), r.get("id"), "id",
                           "factory raised no requests")

    # "other" must stay under 15 percent of parts and of requests (true catalogue category).
    OTHER_LIMIT = 0.15
    part_cat = {str(r.get("id")): r.get("category") for r in world_entities["parts"]}
    n_parts = len(world_entities["parts"])
    n_other_parts = sum(1 for r in world_entities["parts"] if r.get("category") == "other")
    report.checked("category_other_share", 2)
    if n_parts and n_other_parts / n_parts > OTHER_LIMIT:
        report.violate("category_other_share", rel(SYNTH / "world.json"), None, "parts",
                       f"'other' is {n_other_parts}/{n_parts} parts, above {OTHER_LIMIT:.0%}")
    with_part = [r for r in syn["requests"][1] if r.get("expected_part_id")]
    n_other_req = sum(1 for r in with_part if part_cat.get(str(r.get("expected_part_id"))) == "other")
    if with_part and n_other_req / len(with_part) > OTHER_LIMIT:
        report.violate("category_other_share", rel(syn["requests"][0]), None, "requests",
                       f"'other' is {n_other_req}/{len(with_part)} part requests, above {OTHER_LIMIT:.0%}")

    # Unreadable dates: a null observed_at must be tagged unreadable_date in stock_truth, and vice versa.
    truth_map = syn["stock_truth"][1]
    for r in syn["stock"][1]:
        tags = set((truth_map.get(r.get("id")) or {}).get("tags", []))
        report.checked("unreadable_date_tagging")
        unreadable_tag = "unreadable_date" in tags
        if (r.get("observed_at") is None) != unreadable_tag:
            report.violate("unreadable_date_tagging", rel(syn["stock"][0]), r.get("id"), "observed_at",
                           "null observed_at and the unreadable_date tag disagree")
        if unreadable_tag and not r.get("date_raw"):
            report.violate("unreadable_date_tagging", rel(syn["stock"][0]), r.get("id"), "date_raw",
                           "unreadable row has no raw date text to review")

    # Dashboard keyword rule (web/js/ops.js categoryOf): informational, not a hard check.
    RULE_WORDS = [("bearing", ["bearing", "बेयरिंग", "बियरिंग", "brg"]), ("belt", ["belt", "बेल्ट", "v-belt"]),
                  ("sensor", ["sensor", "सेंसर", "proximity"]), ("valve", ["valve", "वाल्व", "solenoid"]),
                  ("motor", ["motor", "मोटर"]), ("gearbox", ["gearbox", "gear box", "गियर"]),
                  ("seal", ["seal", "सील", "gasket", "o-ring"])]

    def keyword_category(text: str) -> str:
        low = text.lower()
        for name, words in RULE_WORDS:
            if any(w in low for w in words):
                return name
        return "other"

    kw_web = [keyword_category(str(r.get("part_query", ""))) for r in web["requests"][1]]
    kw_other = kw_web.count("other") / len(kw_web) if kw_web else 0.0

    # ---------------- assemble output
    checks_out = {
        name: {"checked": v["checked"], "violations": v["violations"], "hard": True, "passed": v["violations"] == 0}
        for name, v in sorted(report.checks.items())
    }
    hard_total = sum(v["violations"] for v in report.checks.values() if v["hard"])
    out = {
        "generated_by": "scripts/validate_data.py",
        "inputs": {
            "synthetic": sorted(rel(p) for p in SYNTH.glob("*.json")),
            "web": sorted(rel(p) for p in WEB.glob("*.json")),
            "models": rel(MODELS),
            "offers_files_found": [rel(p) for p in offers_files],
        },
        "summary": {
            "checks_run": len(checks_out),
            "hard_violations": hard_total,
            "total_violations": report.total_violations,
            "listed_violations": len(report.violations),
            "violation_list_capped_at": VIOLATION_CAP,
            "status": "pass" if hard_total == 0 else "fail",
        },
        "checks": checks_out,
        "notes": [
            f"Dashboard keyword rule (ops.js categoryOf) puts {kw_other:.0%} of web requests in 'other'; "
            "the true part category share is checked as a hard rule above.",
            f"Offers checked: {sum(len(recs) for _, recs in offers)} records across {len(offers)} file(s).",
        ],
        "violations": report.violations,
    }
    REPORT.parent.mkdir(parents=True, exist_ok=True)
    REPORT.write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")

    print(json.dumps(out["summary"], indent=2))
    return 0 if hard_total == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
