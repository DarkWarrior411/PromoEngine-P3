# Final Submission Report — Aptos P3 (PromoEngine)

## A. Requirements Compliance Matrix

| Requirement | Implementation Location | Test Performed | Actual Result | Evidence | Status |
|---|---|---|---|---|---|
| 40 golden carts + >= 8 greedy-failure cases + oracle agreement | `harness/golden-carts.json`, `harness/oracle.js`, `src/services/pricing/optimizer.js` | `npm run harness`, `tests/units/golden.test.js` | 40/40 passed; 9 greedy-failure cases confirmed by oracle | `npm run harness` output | PASS |
| Strict `BUY_X_GET_Y` (`CHEAPEST`) | `src/services/pricing/candidate-generator.js` (`buyXGetY`) | `tests/units/candidate-generator.test.js` (CAP/HAT, ties, multi-line, overlap, 1000-run determinism) | All passed | `npm run test:unit` | PASS |
| Integer minor units & largest-remainder allocation + 333/333/334 partial refund | `src/services/pricing/discount-allocator.js`, `src/services/redemption/refund.js` | `tests/units/discount-allocator.test.js`, `tests/units/refund.test.js`, `tests/integration/redemption.test.js` | Exact minor-unit sums; 666 refund on 334 unit | `npm run test:unit`, `npm run test:integration` | PASS |
| Nth-visit promotion data flow (`visits` ingestion + quote evaluation) | `src/routes/visits.routes.js`, `src/controllers/visits.controller.js`, `src/services/visits/visit.service.js`, `src/repositories/visit.repository.js` | `tests/integration/visits.test.js` (API -> DB -> quote, duplicates, invalid IDs, branches, history, concurrency) | All 6 tests in `visits.test.js` passed | `npm run test:integration` | PASS |
| Cross-replica rule publication consistency (atomic per-replica snapshot + bounded propagation) | `src/services/rules/snapshot-provider.js`, `src/services/rules/rule-set.service.js` | `tests/functional/publish-under-load.test.js` (200+ quotes mid-publish, 200 replays, rapid publish ordering, unavailable replica recovery) | All 4 tests in `publish-under-load.test.js` passed | `npm run test:functional` | PASS |
| 200 concurrent redemptions across 2 replicas (once-per-30-days) | `src/services/redemption/redemption.service.js`, `src/db/migrations/001_init.sql` | `tests/functional/redemption-two-replicas.test.js`, `tests/integration/redemption.concurrent.test.js` | 1 winner (2400), 199 repriced (4000) with `CUSTOMER_LIMIT_UNAVAILABLE` | `npm run test:functional`, `npm run test:integration` | PASS |
| Required `Idempotency-Key` on mutations | `src/middleware/idempotency.js` | `tests/integration/redemption.test.js`, `tests/integration/rule-versioning.test.js`, `tests/integration/visits.test.js` | Missing key -> 400 `IDEMPOTENCY_KEY_REQUIRED`; body mismatch -> 409 | `npm run test:integration` | PASS |
| Accurate traces & `visit.nth` validation cap | `src/services/pricing/trace-builder.js`, `src/services/pricing/rule-validator.js` (`MAX_VISIT_NTH = 10000`) | `tests/units/pricing-engine.test.js`, `tests/units/rule-validator.test.js` | `WORSE_TOTAL`, `CUSTOMER_LIMIT_UNAVAILABLE`, `notApplicableCount`, non-beneficial bundles, `1..10000` verified | `npm run test:unit` | PASS |
| Performance target (`p95 < 50 ms` at `200 rps`, 30 lines, 500 rules, 5000 products) | `src/services/pricing/pricer.js`, `src/services/pricing/pricing-worker.js`, `harness/load-test.js` | 30 s `harness/load-test.js` (`docs/load-results.txt`) + CPU/Mem sampling | 6,069 responses, 202.3 rps, 0 errors, `p50 19.30 ms`, `p95 70.15 ms`, `p99 180.06 ms` (`< 50 ms` target UNMET; pure `priceCart()` is `0.36 ms` p50 / `1.13 ms` p95) | `docs/load-results.txt` | PARTIAL |
| Docker Compose deployment (`db`, `app1`:3001, `app2`:3002) | `Dockerfile`, `docker-compose.yml` | `docker compose config`, `docker compose up --build -d`, health, convergence, quote/replay/redeem/confirm, restart, `down`/`up -d` persistence | All verified end-to-end | Docker execution output | PASS |
| 1–2 page design document (`docs/design.md`, `docs/design.pdf`) | `docs/design.md`, `docs/design.pdf` | Edge headless PDF render & `/Count` check | Rendered to **2 pages** | `docs/design.pdf` | PASS |
| Security & secret scan | `.gitignore`, `.env.example`, `docker-compose.yml`, git history | `git log --all` + regex secret scan (`gitleaks` not installed) | 0 secrets/internal AI files in tracked files or reachable history | Git & regex scan | PASS |

## B. Test Summary

- **Unit tests (`npm run test:unit`)**: **16/16** suites, **179/179** tests passed (exit `0`).
- **Integration tests (`npm run test:integration`)**: **10/10** suites, **49/49** tests passed (exit `0`).
- **Functional tests (`npm run test:functional`)**: **2/2** suites, **6/6** tests passed (exit `0`).
- **Golden carts (`npm run harness`)**: **40/40** passed; **9** greedy-failure cases confirmed by exhaustive oracle (exit `0`).
- **Concurrency tests**: 200 concurrent redemptions across 2 real Node replica processes passed (1 winner, 199 repriced).
- **Version replay tests**: 200 historical quote replays after mid-traffic publish passed (`matchesOriginal: true`).
- **Docker tests**: `docker compose up --build -d`, `3001`/`3002` health checks, publish convergence, quote/replay/redeem/confirm, `app2` restart, and `down`/`up -d` persistence all passed.
- **Lint (`npm run lint`)**: Passed (`0` errors, exit `0`).
- **JS syntax (`node --check`)**: Passed across all `.js` files in `src/`, `harness/`, `scripts/`.
- **Security scans**: Git history and source/config regex scan passed (`0` secrets, `0` `.env`/`.claude`/`CLAUDE.md`/`.bundle` files). `gitleaks` CLI was not installed in this environment.

## C. Performance Report

- **Environment**: `12th Gen Intel(R) Core(TM) i7-12650H x4, 15.7 GiB, win32 10.0.26300, node v22.20.0` (single replica sharing 4 vCPUs with `embedded-postgres` and `autocannon`).
- **Workload**: 30 cart lines, 500 active rules, 5,000 products, 200 rps target, 30 s duration, 20 connections.
- **Measured (`docs/load-results.txt`)**: `6,069` responses, `202.3` rps, `0` non-2xx/errors/timeouts, `p50: 19.30 ms`, `p95: 70.15 ms`, `p99: 180.06 ms`, `max: 626.04 ms`, CPU `66.7%`, Memory `13,808 / 16,052 MiB`.
- **Comparison with Aptos target (`p95 < 50 ms`)**: **Unmet** on this 4-vCPU single-replica host (improved from `82.8 ms` to `70.15 ms`). Profiling (`node harness/profile-quote.mjs`) proves pure `priceCart()` takes **`0.363 ms` (p50) / `1.134 ms` (p95)**; the bottleneck is synchronous PostgreSQL `INSERT INTO quotes` WAL flush contention shared across 4 vCPUs. Next concrete optimization: decouple/batch non-financial quote persistence (`synchronous_commit = off` or async quote writer) and run DB/load generator on separate cores.

## D. Known Limitations

- Single-replica 4-vCPU load test `p95` (`70.15 ms`) exceeds the `50 ms` target due to synchronous PostgreSQL WAL flush contention on 4 shared vCPUs.
- `gitleaks` CLI was not installed; secret verification used `git log --all` history inspection and regex scanning.
- Stackable promotions are restricted to `ORDER_THRESHOLD` rules; single-currency deployment; no admin authentication or UI.

## E. Submission Confirmation

- **Documentation verification**: `README.md`, `docs/design.md`, `docs/design.pdf` (2 pages, formatted table, no local paths/timestamps), `docs/decisions.md`, `docs/release-checklist.md`, and `harness/README.md` reconciled; `harness/profile-quote.mjs` included.
- **GitHub Repository**: `https://github.com/DarkWarrior411/PromoEngine-P3` (branch `main`, latest pushed commit `a256ebb541bae9f9f18b5eaf7674892d3be4f42a`; local doc/ZIP polish committed separately without auto-pushing).
- **Final ZIP**: `KumarAadarshSuman_P3.zip` (single top-level `PromoEngine/` directory; excludes `.git/`, `.env`, `node_modules/`, `.npm-cache/`, `.claude/`, `CLAUDE.md`, `plans/`, `temp/`, `*.bundle`, `*.zip`; verified via `tar -tf` and clean extraction).
- **Design PDF**: `docs/design.pdf` (**2 pages**, verified visually and via `/Count 2`).
