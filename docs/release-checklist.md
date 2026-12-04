# Release Checklist

Checked 2026-12-05 on Windows 11 (`12th Gen Intel(R) Core(TM) i7-12650H x4`, 15.7 GiB, Node `v22.20.0`, Docker `29.10.1`).

## Verification Commands

| Command | Result |
|---|---|
| `npm run test:unit` | PASS (`16/16` suites, `179/179` tests, exit code `0`) |
| `npm run test:integration` | PASS (`10/10` suites, `49/49` tests, exit code `0`) |
| `npm run test:functional` | PASS (`2/2` suites, `6/6` tests, exit code `0`) |
| `npm run harness` | PASS (`40/40` golden carts, `9` greedy-failure cases confirmed by oracle, exit code `0`) |
| `npm run lint` | PASS (`eslint .`, exit code `0`) |
| `node --check` (all `.js` in `src/`, `harness/`, `scripts/`) | PASS (exit code `0`) |
| `docker compose up --build -d` (`app1`:3001, `app2`:3002, `db`) | PASS (health, publish convergence, quote/replay/redeem/confirm, restart, `down`/`up -d` persistence) |
| `npm run load` (`docs/load-results.txt`) | `6069` responses, `202.3` rps, `0` errors, `p50 19.30 ms`, `p95 70.15 ms` (`50 ms` target UNMET on 4-vCPU single-replica run), `p99 180.06 ms` |

## Checklist Items

| Item | Status | Evidence / Notes |
|---|---|---|
| `docker compose up --build -d` | DONE | Verified `db`, `app1` (`3001`), `app2` (`3002`), convergence, restart, and `pgdata` persistence. |
| Nth-visit data flow (`POST /api/v1/visits`) | DONE | `src/routes/visits.routes.js`, `src/services/visits/visit.service.js`, `tests/integration/visits.test.js`. |
| Cross-replica publication consistency | DONE | `snapshot-provider.js`, `tests/functional/publish-under-load.test.js` (including rapid publish & replica recovery). |
| BOGO strict `CHEAPEST` + CAP/HAT + G04/X25 | DONE | `src/services/pricing/candidate-generator.js`, `tests/units/candidate-generator.test.js`, `harness/golden-carts.json`. |
| Trace accuracy & `MAX_VISIT_NTH = 10000` | DONE | `trace-builder.js`, `candidate-generator.js`, `rule-validator.js`, unit tests. |
| Mandatory `Idempotency-Key` on mutations | DONE | `src/middleware/idempotency.js`, integration & functional tests. |
| Design doc 1–2 pages (`docs/design.pdf`) | DONE | Rendered via Edge headless PDF: **2 pages**. |
| Two-replica 200-redemption & replay | DONE | `tests/functional/redemption-two-replicas.test.js`, `tests/functional/publish-under-load.test.js`. |
