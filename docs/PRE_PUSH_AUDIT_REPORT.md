# Pre-Push Independent Audit Report — PromoEngine (Aptos P3)

**Audit Date:** 2026-12-05  
**Repository:** `https://github.com/DarkWarrior411/PromoEngine-P3`  
**Branch:** `main` (HEAD `25917dd7e72ec76b4111ef34dc1bd9df6fed1fcf`, ahead of `origin/main` by 2 commits: `ab1ebed`, `25917dd`)

---

## 1. Requirement-by-Requirement Checklist

| Original Aptos Requirement | Relevant Implementation File(s) | Test Executed | Actual Test Result | Evidence | Status |
|---|---|---|---|---|---|
| Pricing engine: all 5 effect types + 2 wrappers, eligibility, stacking/exclusivity, exact branch-and-bound, strict `BUY_X_GET_Y` `CHEAPEST`, accurate trace | `src/services/pricing/candidate-generator.js`, `optimizer.js`, `rule-validator.js`, `trace-builder.js`, `pricing-engine.js` | `npm run test:unit` | **16/16** suites, **179/179** tests passed (exit `0`) | Jest unit run output | **PASS** |
| Golden carts: 40 golden carts, >= 8 greedy-failure cases, exhaustive oracle confirmation | `harness/golden-carts.json`, `harness/run-golden.js`, `harness/oracle.js`, `harness/greedy-baseline.js` | `npm run harness` | **40/40** passed; **9** greedy-failure cases confirmed by oracle (exit `0`) | Harness table output | **PASS** |
| Exact money allocation: integer minor units, largest-remainder, `333/333/334` partial refund | `src/services/pricing/discount-allocator.js`, `src/services/redemption/refund.js` | `npm run test:unit` (`discount-allocator.test.js`, `refund.test.js`), `tests/integration/redemption.test.js` | Exact sums; `666` minor refund on `334` unit | Unit & integration test output | **PASS** |
| Nth-visit promotions: API ingestion, PostgreSQL persistence, duplicate/idempotency handling, invalid IDs, multi-branch, concurrency | `src/routes/visits.routes.js`, `src/controllers/visits.controller.js`, `src/services/visits/visit.service.js`, `src/repositories/visit.repository.js` | `npm run test:integration` (`tests/integration/visits.test.js`) + Docker E2E Step 3–5 | **6/6** tests in `visits.test.js` passed; Docker `POST /visits` + `AUDIT_NTH2` applied at visit 2 (`totalMinor: 2100`) | Integration & Docker E2E output | **PASS** |
| Rule versioning: immutable versions, publish, historical replay, publish under traffic, rapid ordering, unavailable-replica recovery | `src/services/rules/rule-set.service.js`, `src/services/rules/snapshot-provider.js`, `src/repositories/rule-set.repository.js` | `npm run test:integration` (`rule-versioning.test.js`, `replay.test.js`), `npm run test:functional` (`publish-under-load.test.js`) + Docker E2E | **200+** quotes mid-publish with zero mixed versions; **200** replays matched; rapid publish (`v4`) & stopped-replica recovery passed | Functional & Docker E2E output | **PASS** |
| Redemption & concurrency: once-per-30-days, 200 concurrent attempts across 2 replicas, 1 winner, 199 repriced with trace, idempotency, confirm/cancel | `src/services/redemption/redemption.service.js`, `src/middleware/idempotency.js`, `src/db/migrations/001_init.sql` | `npm run test:functional` (`redemption-two-replicas.test.js`), `npm run test:integration` (`redemption*.test.js`) + Docker E2E | **1** winner (`2400`), **199** repriced (`4000`) with `CUSTOMER_LIMIT_UNAVAILABLE`; confirm & cancel verified | Functional, integration & Docker E2E output | **PASS** |
| Independent multi-replica Docker Compose verification (`db`, `app1`, `app2`, persistence across `down`/`up -d`) | `Dockerfile`, `docker-compose.yml` | Isolated `promoengine-audit` (`ports 13001/13002`, volume `promoengine-audit_pgdata`) via `audit-docker-e2e.mjs` | Exit `0`: health (`app1`, `app2`), publish/converge, visits, quote/replay, redeem/confirm/cancel, `app2` restart, rapid publish + recovery, DB counts `2, 2` before & after `down`/`up -d` | `audit-docker-e2e.mjs` output | **PASS** |
| Performance: 30-line cart, 500 rules, 5,000 products, 200 rps, 30 s, `p95 < 50 ms` | `src/services/pricing/pricer.js`, `pricing-worker.js`, `harness/load-test.js` | 30 s load test (`audit-perf.mjs`) on 4-vCPU host | **6,069** responses, **202.3 rps**, **0** errors, `p50: 19.3 ms`, `p95: 70.1 ms` (missed `< 50 ms`), `p99: 180.1 ms`, CPU `66.7%`, Mem `13,808/16,052 MiB` | `docs/load-results.txt` & `audit-perf.mjs` | **PARTIAL** |
| Complete static & regression suite (ESLint + `node --check`) | `eslint.config.js`, `src/`, `harness/`, `scripts/` | `npm run lint` + `node --check` on all `.js` files | `0` lint errors; syntax check passed | Lint & syntax output | **PASS** |
| Security & repository hygiene | `.gitignore`, `.env.example`, `docker-compose.yml`, git history | `git log --all` + regex secret scan (`gitleaks` unavailable) | `0` hardcoded secrets, `0` `.env`/`.claude`/`CLAUDE.md`/`.bundle` files in tracked files or reachable history | Git & regex scan | **PASS** |
| Documentation & Design PDF (`docs/design.md`, `docs/design.pdf` <= 2 pages, `README.md`) | `README.md`, `docs/design.md`, `docs/design.pdf`, `docs/decisions.md`, `docs/FINAL_SUBMISSION_REPORT.md` | Edge headless PDF render & `/Count` check + README/route inspection | `docs/design.pdf` is **2 pages** (`/Count 2`); routes & docs match | PDF render output | **PASS** |
| Final ZIP (`KumarAadarshSuman_P3.zip`) | `../KumarAadarshSuman_P3.zip` | Regenerated from final `main` commit (`git archive`) and verified via clean extraction | Single `PromoEngine/` root, all required files present, no `.git`/`.env`/`node_modules`/internal AI files | `tar -tf` & extraction check | **PASS** |

---

## 2. Summary Counts

- **Total requirements audited:** `12`
- **PASS:** `11`
- **PARTIAL:** `1` (Performance: `p95 = 70.15 ms` vs `< 50 ms` target on 4-vCPU single-replica host; `202.3 rps`, `0` errors)
- **FAIL:** `0`
- **BLOCKED:** `0`

---

## 3. Detailed Audit Findings

### Performance Verification
- **Measured (30 s, 30 lines, 500 rules, 5,000 products, 1 replica on `12th Gen Intel(R) Core(TM) i7-12650H x4, 15.7 GiB, win32, node v22.20.0`):**
  - Responses: `6,069` | Throughput: `202.3 rps` | Error rate: `0%` (`0` non-2xx, `0` errors, `0` timeouts)
  - Latency: `p50 = 19.30 ms`, `p95 = 70.15 ms` (vs `82.8 ms` earlier; `< 50 ms` target remains **UNMET**), `p99 = 180.06 ms`, `max = 626.04 ms`
  - System utilization: CPU `66.7%`, Memory `13,808 / 16,052 MiB` (free memory `2,367 -> 2,244 MiB`)
  - Bottleneck & next optimization: pure `priceCart()` (`node harness/profile-quote.mjs`) is `0.363 ms` (p50) / `1.134 ms` (p95); bottleneck is synchronous PostgreSQL `INSERT INTO quotes` WAL flush contention across 4 shared vCPUs. Next optimization: decouple/batch quote persistence (`synchronous_commit = off` or async quote writer) and separate DB/load-generator hosts.

### Docker Verification
- Isolated project `promoengine-audit` (`ports 13001/13002`, volume `promoengine-audit_pgdata`) passed every check with exit code `0` and left `promoengine_pgdata` untouched.

### Security Verification
- Branch: `main`, no `.env` tracked, `.env.example` uses placeholders only, no hardcoded credentials in `src/` or `docker-compose.yml`, no internal AI files (`.claude/`, `CLAUDE.md`) or `.bundle` files in tracked files or reachable Git history. `gitleaks` CLI was not installed in this environment.

### ZIP Verification & Remaining Issues
1. `KumarAadarshSuman_P3.zip` regenerated from final `main` commit (`git archive --format=zip --prefix=PromoEngine/ HEAD`) and verified via clean extraction.
2. Performance `< 50 ms` p95 target remains unmet on 4 shared vCPUs (`70.15 ms` p95) due to synchronous PostgreSQL WAL flush contention.
