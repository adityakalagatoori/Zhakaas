# SpareSetu release check

Command: `python -m pytest tests/release -q -p no:cacheprovider`
Test file: `tests/release/test_release_checks.py` (read-only; no source file is changed)

Result: **31 passed, 0 failed**

## Checks

| # | Check | Tests | Result |
|---|---|---|---|
| 1 | Feature routers are discovered under `backend/src/features/` (at least 10) | 1 | PASS |
| 2 | Each feature router is imported and included in `backend/src/api.py` (`anomaly, auction, downtime_meter, forecast, mutual_aid, pickup_route, substitution, telemetry, trust, voice_order`) | 10 | PASS (10/10) |
| 3 | Each router's `/api/v1/features/...` prefix is served by the imported app (checked against the app's OpenAPI paths) | 10 | PASS (10/10) |
| 4 | Literal `store.put` / `store.list` calls are found in `backend/src` (scan sanity check) | 1 | PASS |
| 5 | Every collection used in those calls is in `store.COLLECTIONS` (lines containing `expect_raises(` are skipped; they are negative self-tests) | 1 | PASS |
| 6 | `mutual_aid.POOL_COLLECTIONS` are in `store.COLLECTIONS` | 1 | PASS |
| 7 | HTML fragments referenced by `web/js/router.js` are found (`views/home, factory, supplier, ops, map`) | 1 | PASS |
| 8 | Every HTML fragment referenced by `web/js/router.js` exists under `web/` | 5 | PASS (5/5) |
| 9 | `scripts/validate_data.py` exits 0 | 1 | PASS |

## Notes

- Check 8 failed on the first run because `web/views/` did not exist yet. It was created by a separate change before the final run, and all five fragments now exist.
- `scripts/validate_data.py` writes `data/quality_report.json` as a side effect (its documented behaviour).
- The validator reported `checks_run: 7`, `hard_violations: 0`, `status: pass`.
- Router-to-HTML: the feature routers do not reference HTML. The "router" that references pages is the frontend `web/js/router.js`, so check 7 and 8 use it.

## Failures

None in the final run.
