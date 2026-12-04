# PromoEngine design

PromoEngine prices a cart at the lowest valid total. It is a modular monolith. One Node process is one replica. Replicas share one PostgreSQL database.

## Components

```
client
  |  HTTP /api/v1
  v
routes -> controllers          (HTTP only, Zod validation)
  |
  v
services
  |-- quotes      -> pricing (pure) -> quote row
  |-- rules       -> publish (1 transaction + NOTIFY)
  |-- redemption  -> claims, orders
  |
snapshot-provider (in memory, per replica)  <-- LISTEN + 1 s poll
  |
repositories (all SQL) -> PostgreSQL 16
workers: claim-expiry
```

`src/services/pricing/` is pure. It has no DB and no clock. The pipeline is: validator, compiler, candidate generator, optimizer, allocator, trace builder. `harness/` is test tooling. `src/` never imports it.

## Data model

- `rule_sets` and `promotion_rules`: immutable versions. A published set never changes.
- `system_config`: the pointer to the active rule set.
- `quotes`: request, result, rule version, and resolved context (`asOf`, visits). Replay reads only this row.
- `orders` and `order_lines`: a redeemed quote with per-unit allocations.
- `promotion_claims`: PENDING, REDEEMED, CANCELLED, or EXPIRED. A partial unique index allows one PENDING claim per customer and promotion.
- `customer_promotion_state`: one row per customer and promotion. It is the lock target.
- `visits`: one row per visit. `idempotency_keys`: stored answers for write retries.

## Consistency model

The model is **atomic snapshot activation per replica with bounded propagation**.

1. Publish is one transaction. It validates, flips the active pointer, and sends NOTIFY.
2. Each replica holds a dedicated LISTEN connection. On NOTIFY it loads and compiles the full version. Then it swaps one reference.
3. A 1 s poll covers lost notifications and listener reconnects. The quote path never queries the pointer.
4. A quote reads the snapshot reference once. It stores the version ID. It cannot mix rules.
5. If a load fails, the replica keeps the last good snapshot and retries.

Two replicas can serve different versions for a short time. The bound is the NOTIFY delay, or the poll period (1 s) after a missed NOTIFY. The functional test publishes under load on two processes. It checks that each quote has one version and that both replicas converge.

Redemption uses the database. A redeem locks the quote, then state rows sorted by (customer, promotion), then claim rows. Confirm and cancel lock the order first. The expiry worker locks state rows, then claims, then orders. So the order is not the same on every path, and two paths can deadlock (40P01). Redeem, confirm, cancel and each expiry batch retry once on 40P01. The redeem path loads the quote's rule set on its own transaction client, so it takes no second connection. The partial unique index stops a second PENDING claim. Claim windows use the DB clock. The expiry worker frees stale claims. A redeem retries once on deadlock (40P01). A test with 200 parallel redeems on two replicas passes.

## Best-price algorithm

The optimizer is exact branch and bound. Each rule makes candidates. A candidate claims units. The search picks a set of candidates that do not share units and do not break exclusivity. It minimizes the final total. Pruning uses a strict `<` bound, so ties still reach the tie-break.

Greedy fails. Case G01 is a 5000 cart (two shirts at 2000, one cap at 1000). Buy-two-get-one-cap saves 1000. A 40 percent shirt rule saves 1600. The two rules both need the shirts, so they cannot combine. A greedy pass that takes the buy-two-get-one rule first ends at 4000. The best choice is the 40 percent rule alone, at 3400. The harness has nine carts where the greedy baseline fails (G01 to G08 and one more). The oracle confirms the optimizer total on all nine.

Ties: higher priority, then smaller rule IDs, then smaller candidate IDs. All arrays are sorted. Units of one line are identical, so candidates are count patterns, not subsets. This keeps the search small.

Buy-X-get-Y with `CHEAPEST`: a free unit never costs more than a bought unit that could also be a get unit. Among separate get lines, the optimizer picks the free units that give the lowest total. So it can free a dearer get unit when that saves more (buy 2 shirts, get 1 of cap or hat: a 1000 hat is free before a 500 cap). The spec goal is the lowest total, so this was kept on purpose.

Order rules apply after item effects. One formula in `order-basis.js` serves both the optimizer and the trace.

If the node count passes `MAX_SEARCH_NODES`, the service throws `ComplexityError` (422). It never returns a best-so-far price.

## Exact money

Money is integer minor units. There are no floats. Percent savings use `floor(price * bp / 10000)`. Limits keep every product under 2^53. The order discount uses BigInt and the largest remainder method. The parts sum to the total. Ties go to the last index. The result checks itself before it leaves the engine. Refunds use the stored per-unit parts.

## Failure modes

| Failure | Behavior |
|---|---|
| Cart too complex | 422. No price returned. |
| Snapshot load fails | Keep last good snapshot. Retry. |
| NOTIFY lost | Poll finds the new version within 1 s. |
| Database down | `/health` returns 503. Writes fail. |
| Client retries a write | Idempotency key returns the stored answer. |
| Replica dies after redeem | Claim stays PENDING. The worker frees it after the TTL. |
| Deadlock in redeem | One retry. A second deadlock returns 500. |

## Tests

- Unit: every pricing module. An exhaustive oracle checks the optimizer on small carts.
- Golden: 40 carts written for this project (G01 to G08, X01 to X32). Invariants are checked for each.
- Integration: real PostgreSQL (`embedded-postgres`). Versioning, quotes, replay, redemption, concurrent claims, forced deadlock.
- Functional: two real Node processes. 200 parallel redeems. Publish under load with replay.
- Final run: see `plans/promoengine/release-checklist.md`.

## Measured performance

Profile: 30 lines per cart, 500 rules, 5000 products, 200 rps target, 30 s, one replica. Machine: i5-12450HX, 15.7 GiB, Windows 11, Node 22.12.

| Run | p50 | p95 | p99 | Throughput | Errors |
|---|---|---|---|---|---|
| Before (loose order bound, in-process) | 29.3 ms | 155.1 ms | 441.8 ms | 187.7 rps | 0 |
| Tighter order bound, in-process | 25.8 ms | 35.5 ms | 45.4 ms | 200 rps | 0 |
| Plus worker pool (default, 11 threads here) | 17.7 ms | 28.6 ms | 43.0 ms | 200 rps | 0 |

**The p95 target of 50 ms is met** on this profile (28.6 ms). Two changes did it.

1. Order bound. The old bound assumed that a scope-claiming order rule stays possible after any item rule is picked. It does not. The bound now counts only the order rules that are still possible. On the 300 load carts, nodes fell from 1,650,520 to 34,453. The slowest cart fell from 112 ms to 7 ms. Totals did not change.
2. Worker pool. Quotes are priced in `worker_threads` (`PRICING_WORKERS`, default cores - 1). A slow cart no longer blocks other requests. A pool of 3 gave nearly the same result as 11.

An exclusivity-group bound was tried. It removed 0.2% of the nodes on a 1000-product catalog and made each node slower. It was removed.

Weakness: dense catalogs still fail. With 300 products, 298 of 300 carts return 422 at the node limit. The search stays exact. It does not return a price it cannot prove. Replay and redeem still price in-process.

Results: `temp/promoengine/load-results.txt`. The load test also ran on two replicas (two `node src/server.js` processes, 5 pricing workers each, one database). Result: 200 rps, 0 errors, p50 12.3 ms, p95 18.6 ms, p99 28.5 ms. Both replicas reported the same snapshot version (16) after the publish. The 50 ms p95 target is met.

## Deliberate cuts and risks

- Stacking only for order-threshold rules. At most one order rule per quote.
- No multi-currency. No authentication. No UI.
- Docker files untested (Docker is not installed here).
- Load test ran on two local processes, not on Docker Compose.
- Quote `asOf` uses the app clock. Clock skew between replicas can change which visit month a quote uses.
- The 1M node limit can reject a valid dense cart. This is an honest failure, not a wrong price.
