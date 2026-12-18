#!/usr/bin/env python3
"""Generate the deterministic SpareSetu synthetic world (seed 42).

Usage:  python scripts/generate_synthetic.py

Writes:
  data/synthetic/world.json        clusters, factories, suppliers, parts (full phones, test use only)
  data/synthetic/stock.json        4200 messy stock rows (part_id left null until matched; unreadable
                                   dates keep their raw text in date_raw with observed_at null)
  data/synthetic/stock_truth.json  expected match and outcome per stock row
  data/synthetic/requests.json     800 requests with expected part and outcome
  data/synthetic/edge_cases.json   labelled tricky cases
  web/data/clusters.json, factories.json, suppliers.json (phones masked), parts.json,
  web/data/requests.json (first 300 requests) for the offline frontend.
  data/synthetic/offers.json and web/data/offers.json, built by replaying dispatch.attach_offers
  over the web snapshot requests.
"""
from __future__ import annotations

import copy
import json
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend" / "src"))

import synth  # noqa: E402

# backend/ is the parent of the `src` package that dispatch.py lives in (it uses relative imports).
sys.path.insert(0, str(ROOT / "backend"))
from src import dispatch  # noqa: E402
from src.store import InMemoryStore  # noqa: E402

OFFER_REQUESTS = synth.N_WEB_REQUESTS  # offers are generated for the web snapshot set (first N requests)


def write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def mask_record(rec: dict) -> dict:
    out = copy.deepcopy(rec)
    if "contact_phone" in out:
        out["contact_phone"] = synth.mask_phone(out["contact_phone"])
    return out


def build_offers(bundle: dict) -> list[dict]:
    """Run the real dispatch.attach_offers flow over the synthetic world, so offers match the app.

    Stock rows are only visible to matching once their part is known, so each stock row gets the
    part from stock_truth when the truth says it is a clean match. Each request is replayed as a
    fresh `open` request at synth.NOW, and the offers the dispatcher creates are collected.
    """
    world = bundle["world"]
    truth = bundle["stock_truth"]
    store = InMemoryStore()
    for part in world["parts"]:
        store.put("parts", part["id"], part)
    for sup in world["suppliers"]:
        store.put("suppliers", sup["id"], sup)
    for fac in world["factories"]:
        store.put("factories", fac["id"], fac)
    for row in bundle["stock"]:
        t = truth[row["id"]]
        if t["expected_outcome"] != "match" or not t.get("true_part_id"):
            continue
        store.put("stock", row["id"], {**row, "part_id": t["true_part_id"]})

    request_ids = []
    for req in bundle["requests"][:OFFER_REQUESTS]:
        if req.get("expected_outcome") not in ("matched", "no_match"):
            continue
        at = synth.iso(synth.NOW)
        store.put("requests", req["id"], {
            "id": req["id"],
            "factory_id": req["factory_id"],
            "part_query": req["part_query"],
            "qty_needed": req["qty_needed"],
            "urgency": req["urgency"],
            "status": "open",
            "created_at": at,
            "updated_at": at,
            "hold_expires_at": None,
            "history": [{"at": at, "from": None, "to": "open",
                         "actor": "factory:" + req["factory_id"], "note": "request created"}],
        })
        request_ids.append(req["id"])

    for rid in request_ids:
        dispatch.attach_offers(store, rid, synth.NOW)
    return sorted(store.list("offers"), key=lambda o: o["id"])


def main() -> None:
    bundle = synth.generate(synth.SEED)
    world = bundle["world"]
    syn = ROOT / "data" / "synthetic"
    web = ROOT / "web" / "data"

    meta = {
        "seed": synth.SEED,
        "reference_now": synth.iso(synth.NOW),
        "synthetic": True,
        "note": "All names, part descriptions and phone numbers are synthetic.",
        "counts": {
            "clusters": len(world["clusters"]),
            "factories": len(world["factories"]),
            "suppliers": len(world["suppliers"]),
            "parts": len(world["parts"]),
            "stock": len(bundle["stock"]),
            "requests": len(bundle["requests"]),
            "edge_cases": len(bundle["edge_cases"]),
        },
    }

    write_json(syn / "world.json", {"meta": meta, "clusters": world["clusters"],
                                    "factories": world["factories"], "suppliers": world["suppliers"],
                                    "parts": world["parts"]})
    write_json(syn / "stock.json", bundle["stock"])
    write_json(syn / "stock_truth.json", bundle["stock_truth"])
    write_json(syn / "requests.json", bundle["requests"])
    write_json(syn / "edge_cases.json", bundle["edge_cases"])

    web_requests = bundle["requests"][: synth.N_WEB_REQUESTS]
    write_json(web / "clusters.json", world["clusters"])
    write_json(web / "factories.json", [mask_record(f) for f in world["factories"]])
    write_json(web / "suppliers.json", [mask_record(s) for s in world["suppliers"]])
    write_json(web / "parts.json", world["parts"])
    write_json(web / "requests.json", web_requests)

    offers = build_offers(bundle)
    if len(offers) < 30:
        raise SystemExit("expected at least 30 offers, built %d" % len(offers))
    write_json(syn / "offers.json", offers)
    write_json(web / "offers.json", offers)

    # ---- confirm counts ----
    stock_outcomes = Counter(t["expected_outcome"] for t in bundle["stock_truth"].values())
    req_outcomes = Counter(r["expected_outcome"] for r in bundle["requests"])
    edge_cats = Counter(c["category"] for c in bundle["edge_cases"])

    print("Generated (seed %d):" % synth.SEED)
    print("  clusters   %4d  -> web/data/clusters.json" % len(world["clusters"]))
    print("  factories  %4d  -> web/data/factories.json" % len(world["factories"]))
    print("  suppliers  %4d  -> web/data/suppliers.json" % len(world["suppliers"]))
    print("  parts      %4d  -> web/data/parts.json" % len(world["parts"]))
    print("  stock      %4d  -> data/synthetic/stock.json" % len(bundle["stock"]))
    print("  requests   %4d  -> data/synthetic/requests.json" % len(bundle["requests"]))
    print("  web reqs   %4d  -> web/data/requests.json" % len(web_requests))
    print("  offers     %4d  -> data/synthetic/offers.json, web/data/offers.json" % len(offers))
    print("  edge cases %4d  -> data/synthetic/edge_cases.json (%d categories)"
          % (len(bundle["edge_cases"]), len(edge_cats)))
    print("  stock outcomes:", dict(stock_outcomes))
    print("  request outcomes:", dict(req_outcomes))


if __name__ == "__main__":
    main()
