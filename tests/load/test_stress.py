"""Load and stress tests for SpareSetu matching, store concurrency and bulk stock ingest.

Reads only data/synthetic/*.json. Never touches data/runtime and never writes to disk.
Run with:  python -m pytest tests/load -q
"""

from __future__ import annotations

import csv
import io
import json
import math
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SYNTH = ROOT / "data" / "synthetic"

from backend.src import ingest, matcher  # noqa: E402
from backend.src.store import InMemoryStore  # noqa: E402

P95_BUDGET_MS = 50.0
TOP3_MIN_ACCURACY = 0.70
STORE_THREADS = 8
STORE_INCREMENTS = 200
INGEST_ROWS = 3000
INGEST_BUDGET_S = 5.0


def _load(name: str):
    with open(SYNTH / name, encoding="utf-8") as fh:
        return json.load(fh)


@pytest.fixture(scope="module")
def requests_data() -> list[dict]:
    data = _load("requests.json")
    assert isinstance(data, list) and len(data) >= 500, "expected at least 500 synthetic requests"
    return data


@pytest.fixture(scope="module")
def stock_data() -> list[dict]:
    data = _load("stock.json")
    assert isinstance(data, list) and len(data) >= INGEST_ROWS, "expected >= 3000 stock rows"
    return data


@pytest.fixture(scope="module")
def catalogue() -> list[dict]:
    return _load("world.json")["parts"]


def _nearest_rank(values: list[float], pct: float) -> float:
    ordered = sorted(values)
    idx = max(0, math.ceil(pct / 100.0 * len(ordered)) - 1)
    return ordered[idx]


# --------------------------------------------------------------------------- matching

def test_match_latency_p95_and_no_exceptions(requests_data, catalogue):
    texts = [r["part_query"] for r in requests_data]
    # Warm-up so one-time import / regex compile cost is not counted.
    for t in texts[:20]:
        matcher.match_text(t, catalogue)

    latencies_ms: list[float] = []
    errors: list[str] = []
    for r in requests_data:
        text = r["part_query"]
        start = time.perf_counter()
        try:
            matcher.match_text(text, catalogue)
        except Exception as exc:  # noqa: BLE001 - we want every failure recorded
            errors.append(f"{r.get('id')}: {type(exc).__name__}: {exc}")
        latencies_ms.append((time.perf_counter() - start) * 1000.0)

    assert not errors, f"{len(errors)} exception(s) during matching, first: {errors[0]}"
    p95 = _nearest_rank(latencies_ms, 95)
    print(f"\nmatch_text calls={len(latencies_ms)} p95={p95:.2f} ms "
          f"median={_nearest_rank(latencies_ms, 50):.2f} ms max={max(latencies_ms):.2f} ms")
    assert p95 < P95_BUDGET_MS, f"p95 match latency {p95:.2f} ms exceeds {P95_BUDGET_MS} ms"


def test_top3_accuracy_on_known_parts(requests_data, catalogue):
    known_ids = {p["id"] for p in catalogue}
    scored = [r for r in requests_data
              if r.get("part_id") is not None and r["part_id"] in known_ids]
    assert scored, "no requests with a known expected part_id"

    hits = 0
    misses: list[str] = []
    for r in scored:
        ranked = matcher.match_text(r["part_query"], catalogue)
        top3_ids = [part["id"] for part, _score, _notes in ranked[:3]]
        if r["part_id"] in top3_ids:
            hits += 1
        elif len(misses) < 5:
            misses.append(f"{r['id']} expected={r['part_id']} got={top3_ids} "
                          f"query={r['part_query']!r}")

    accuracy = hits / len(scored)
    print(f"\ntop-3 accuracy={accuracy:.3f} ({hits}/{len(scored)} with known part_id)")
    assert accuracy >= TOP3_MIN_ACCURACY, (
        f"top-3 accuracy {accuracy:.3f} below {TOP3_MIN_ACCURACY}; sample misses: {misses}"
    )


# --------------------------------------------------------------------------- store

def test_transact_increments_are_exact_under_threads():
    store = InMemoryStore()
    store.put("audit", {"id": "counter", "n": 0})

    def bump(s):
        doc = s.get("audit", "counter")
        s.put("audit", {"id": "counter", "n": doc["n"] + 1})

    def worker(_i: int) -> None:
        store.transact(bump)

    with ThreadPoolExecutor(max_workers=STORE_THREADS) as pool:
        futures = [pool.submit(worker, i) for i in range(STORE_INCREMENTS)]
        for f in futures:
            f.result()  # re-raises any exception from a worker

    final = store.get("audit", "counter")["n"]
    assert final == STORE_INCREMENTS, f"expected {STORE_INCREMENTS}, got {final} (lost updates)"


# --------------------------------------------------------------------------- ingest

def _stock_sheet_csv(rows: list[dict]) -> str:
    buf = io.StringIO()
    writer = csv.writer(buf, delimiter=",", lineterminator="\n")
    writer.writerow(["Item Name", "Part No", "Spec", "Qty", "Unit"])
    for r in rows:
        writer.writerow([
            r.get("raw_name") or "",
            r.get("part_number_raw") or "",
            r.get("spec_raw") or "",
            r.get("qty_raw") or "",
            r.get("unit_raw") or "",
        ])
    return buf.getvalue()


def test_ingest_3000_rows_under_five_seconds(stock_data):
    rows = stock_data[:INGEST_ROWS]
    text = _stock_sheet_csv(rows)
    assert len(text.encode("utf-8")) <= ingest.MAX_INPUT_BYTES, "synthetic sheet exceeds input limit"

    start = time.perf_counter()
    result = ingest.ingest_stock_sheet(text, "S-LOAD", "sheet")
    elapsed = time.perf_counter() - start

    print(f"\ningest {INGEST_ROWS} rows in {elapsed:.3f} s; report={result.get('report')}")
    assert elapsed < INGEST_BUDGET_S, f"ingest took {elapsed:.3f} s, budget {INGEST_BUDGET_S} s"
    assert result["report"]["total"] == INGEST_ROWS
