# PromoEngine Design

PromoEngine is a modular monolith in Node.js 22 (Express 5, `pg` 8, Zod 3) backed by PostgreSQL 16. It prices a cart at the lowest valid total in integer minor units and returns a deterministic explanation trace. One Node process is one replica; replicas share one database.

## Assumptions and Components

Single-currency deployment (`CURRENCY`, default `INR`), no UI, and no admin authentication. Client-supplied `visitsThisMonth` and `asOf` are ignored unless `TRUST_CLIENT_CONTEXT=true`.

```
client -> HTTP /api/v1 -> routes/controllers (Zod) -> services
  |-- visits      -> transactional visit ingestion (idempotent) -> visits row
  |-- quotes      -> pricing-engine (pure, worker_threads) -> quotes row
  |-- rules       -> publish (1 tx + NOTIFY)
  |-- redemption  -> claims, orders (DB locks + idempotency_keys)
snapshot-provider (in-memory per replica) <-- LISTEN + 1 s poll
repositories (SQL) -> PostgreSQL 16 | workers: claim-expiry
```

`src/services/pricing/` is pure (no DB, no clock) and never imports `harness/`.

## Data Model

- `rule_sets`, `promotion_rules`: immutable published versions; `system_config`: active rule-set pointer.
- `quotes`: request, priced result, rule-set version, resolved context (`asOf`, visits). Replay reads only this row.
- `orders`, `order_lines`: redeemed quote with per-unit discount allocations.
- `promotion_claims`: `PENDING | REDEEMED | CANCELLED | EXPIRED`; partial unique index enforces at most one `PENDING` claim per `(customer_id, promotion_id)`.
- `customer_promotion_state`: lock target per `(customer_id, promotion_id)`; `visits` (`POST /api/v1/visits`), `idempotency_keys`.

## Consistency Model and Version Activation

Snapshot activation is **atomic per replica with bounded propagation** (not simultaneous global cutover across all replicas):

1. Publish runs in one transaction (`FOR UPDATE` on `system_config`): validates rules, assigns a monotonic version, updates the active pointer, and queues `NOTIFY rule_set_published`.
2. Each replica listens on a dedicated connection, verifies the content hash and rules, compiles the immutable snapshot, and atomically swaps one in-memory reference (only when `active.version > snap.version`, preventing stale-version regressions under rapid publishes). A `1 s` fallback poll recovers missed notifications.
3. **Per-quote vs. cross-replica guarantee**: Every individual quote reads `snapshots.current()` once and records `rule_set_version`, so **a quote always evaluates one complete, immutable rule version** and never mixes versions. Across replicas, **both replicas do not switch simultaneously**; instead, propagation is bounded by `NOTIFY`/poll latency, and unavailable replicas do not block publication and converge automatically upon reconnect. Historical versions remain immutable in PostgreSQL for replay.

## Best-Price Algorithm, Semantics, and Trace

- **Exact branch-and-bound**: Enumerates count patterns per line; prunes with strict `<` so equal-total ties reach the deterministic comparator: lower total -> higher priority -> lexicographically smaller rule ID -> smaller pattern ID. Exceeding `MAX_SEARCH_NODES` (1,000,000) returns HTTP 422 `ComplexityError` (never a partial price).
- **Strict `BUY_X_GET_Y` (`CHEAPEST`)**: After reserving buy units, remaining eligible get-units are sorted by unit price ascending (stable `lineId`/`idx` tie-break). Only the cheapest eligible tier(s) are selected; equal-price boundary ties are explored deterministically, and a strictly dearer unit is never freed while a cheaper eligible unit is available.
- **Non-beneficial `BUNDLE_PRICE`**: When `bundlePriceMinor >= qualifying bundle gross`, the bundle produces no discount, is not applied, and is explained in `trace.rejected`.
- **`visit.nth` range**: Validated as a positive integer `1..10000` (`MAX_VISIT_NTH`); visits are ingested transactionally via `POST /api/v1/visits`.
- **Trace**: `applied` and `rejected` (sorted by rule ID) plus `notApplicableCount` (active rules excluded before candidate generation due to nonmatching item or order-scope selectors, without double-counting `rejected`).

## Exact Money and Refund Allocation

All currency is integer minor units (no floats). Percent item discounts use `floor(price * bp / 10000)`. Order-threshold discounts use `BigInt` and largest-remainder allocation across scope lines and units (tie-breaking to the last index), verified by `selfCheck()`. Partial refunds read stored per-unit allocations (`333/333/334` returns `666` when the `334` unit is returned).

## Failure Modes and Recovery

| Failure | Behavior |
|---|---|
| Missing/blank `Idempotency-Key` | HTTP 400 `IDEMPOTENCY_KEY_REQUIRED` on publish, visit, redeem, confirm, cancel; no mutation. |
| Reused key with different body | HTTP 409 `IDEMPOTENCY_KEY_REUSED`. |
| Search exceeds `MAX_SEARCH_NODES` | HTTP 422 `PRICING_COMPLEXITY_EXCEEDED`; no partial result. |
| Snapshot load fails / NOTIFY lost | Keeps last good snapshot; 1 s poll converges. |
| Concurrent 30-day claim | Partial unique index + state lock; 1 winner, losers repriced (`requiresCustomerAcceptance: true`). |
| Deadlock (`40P01`) / replica crash | Redeem, confirm, cancel, expiry retry once on `40P01`; expiry worker releases stale `PENDING` claims. |

## Measured Performance and Deliberate Cuts

- **Benchmark (`docs/load-results.txt`)**: 30 lines, 500 rules, 5000 products, 200 rps, 30 s, 1 replica on `12th Gen Intel(R) Core(TM) i7-12650H x4, 15.7 GiB, win32, node v22.20.0` (CPU `66.7%`, Mem `13,808/16,052 MiB`): `6069` responses, `202.3` rps, `0` errors, `p50 19.30 ms`, `p95 70.15 ms` (`50 ms` target UNMET), `p99 180.06 ms`, `max 626.04 ms`. Profiling (`node harness/profile-quote.mjs`) proves pure `priceCart()` takes `0.36 ms` p50 / `1.13 ms` p95; the bottleneck is synchronous PostgreSQL `INSERT INTO quotes` WAL flush contention across 4 shared vCPUs. Next optimization: decouple/batch quote persistence (`synchronous_commit = off` or async writer). (Historical pre-optimization run: `144.7 ms` p95.)
- **Deliberately left out**: Item-rule stacking (`stackable: true` only on `ORDER_THRESHOLD`), multi-currency, admin auth, and UI. Docker Compose (`db`, `app1`, `app2`) is verified.
