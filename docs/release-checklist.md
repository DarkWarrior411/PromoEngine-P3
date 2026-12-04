# Release Checklist

Checked 2026-12-04 on Windows 11 (`12th Gen Intel(R) Core(TM) i7-12650H x4`, 15.7 GiB, Node `v22.20.0`).

## Verification Commands

| Command | Result |
|---|---|
| `npm run test:unit` | PASS (`16/16` suites, `179/179` tests, exit code `0`) |
| `npm run test:integration` | PASS (`9/9` suites, `43/43` tests, exit code `0`) |
| `npm run test:functional` | PASS (`2/2` suites, `4/4` tests, exit code `0`) |
| `npm run harness` | PASS (`40/40` golden carts, `9` greedy-failure cases confirmed by oracle, exit code `0`) |
| `npm run lint` | PASS (`eslint .`, exit code `0`) |
| `npm run load` (`docs/load-results.txt`) | `5996` responses, `199.9` rps, `0` errors/timeouts/non-2xx, `p50 32.0 ms`, `p95 82.8 ms` (`50 ms` target missed on 4-vCPU single-replica run sharing CPU with DB + autocannon), `p99 126.0 ms` |

## Checklist Items

| Item | Status | Evidence / Notes |
|---|---|---|
| `docker compose up --build` | **NOT VERIFIED** | Docker Compose stack was not run on this machine (Docker CLI present, Compose verification not executed). |
| BOGO strict `CHEAPEST` + CAP/HAT + G04/X25 | DONE | `src/services/pricing/candidate-generator.js`, `tests/units/candidate-generator.test.js`, `harness/golden-carts.json`. |
| Trace accuracy (`WORSE_TOTAL`, `CUSTOMER_LIMIT_UNAVAILABLE`, `notApplicableCount`, non-beneficial bundles) | DONE | `src/services/pricing/trace-builder.js`, `candidate-generator.js`, `tests/units/pricing-engine.test.js`. |
| `visit.nth` validation cap (`MAX_VISIT_NTH = 10000`) | DONE | `src/services/pricing/rule-validator.js`, `tests/units/rule-validator.test.js`. |
| Mandatory `Idempotency-Key` on publish, redeem, confirm, cancel | DONE | `src/middleware/idempotency.js`, integration & functional tests, `README.md`. |
| Design document 1–2 pages | DONE | `docs/design.md` rendered via Edge headless PDF: **2 pages**. |
| Two-replica 200-redemption & publish-under-load | DONE | `tests/functional/redemption-two-replicas.test.js`, `tests/functional/publish-under-load.test.js`. |
| Clean ZIP & clean-extraction verification | DONE | `KumarAadarshSuman_P3.zip` (single `PromoEngine/` root) extracted and verified in Phase 6. |
