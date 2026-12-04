# Decisions

Each entry gives the choice, the reason, and the rejected options. Newest topics last.

## Platform

- **Test database: `embedded-postgres`.** It runs real PostgreSQL from `node_modules`. No Docker is needed. We need real LISTEN/NOTIFY, row locks, advisory locks, and access from two processes. Rejected: `pg-mem` (no NOTIFY, no real lock waits, one process only).
- **Test and dev ports are 25329 to 25332.** Windows reserves 54309 to 54408, and a bind there fails.
- **Test folders are `tests/units`, `tests/integration`, `tests/functional`.** The spec says `tests/unit`. The project rule wins.
- **Exact dependency versions.** No `^` or `~`. The lock file is committed.
- **Docker Compose verified.** `docker compose up --build -d` verified with PostgreSQL 16 (`pgdata` volume) and two replicas (`app1` on `3001`, `app2` on `3002`).

## Pricing

- **Exact branch and bound, never greedy.** Greedy fails on the Aptos example (G01). The search never stops at a node limit and calls the result optimal.
- **Search limit returns 422.** `MAX_SEARCH_NODES` is 1,000,000 (it was 2,000,000). A failing 30-line, 500-rule cart took 720 to 850 ms at 2M nodes and about 240 ms at 1M. Solvable carts used at most 860k nodes. Rejected: 500k (would reject solvable carts).
- **Candidates are count patterns per line.** Units of a line are identical. Unit IDs are assigned at the end. Rejected: explicit unit subsets (too many).
- **Buy-X-get-Y patterns are deduplicated by need and by discounts.** With an order threshold, a lower-saving split can win. Rejected: keep only the maximum saving.
- **Stacking only on order-threshold rules. At most one order rule per quote.** The spec allows rejecting ambiguous stacking. Rejected: layered item stacking (order-dependent meaning).
- **Tie-break comparator is transitive.** Step 2 compares priority values only. A longer list wins on a prefix. IDs are compared in step 3 only. Equal totals prefer more distinct rules when one list is a prefix of the other.
- **Twin patterns are trimmed.** Patterns with the same needs and discounts try only a few counts. An oracle test agrees with this.
- **One order formula, in `order-basis.js`.** The optimizer and the trace both call it. The default basis is the subtotal after item discounts.
- **Order percent uses BigInt.** The aggregate net can pass 2^53 / 10000.
- **Allocator ties go to the last index.** It uses BigInt for `total * weight`.
- **Trace reasons follow a fixed order.** A rule that tied the best total and is blocked gets `UNIT_ALREADY_CLAIMED`. Other losing rules get `WORSE_TOTAL`.
- **Known weakness: the bound ignores exclusivity.** Dense carts can pass the node limit and get 422. This is an honest failure, not a wrong price.
- **`stats` are not part of the normalized result.** `elapsedMs` is measured inside the optimizer.

## Rules and API

- **The rule validator is hand-written, not Zod.** It gives an exact `path` and `code` for each error.
- **Identifiers reject `#`, `:`, `,`, `|`.** These are separators in unit and candidate IDs.
- **Rule drafts are validated on upload.** Invalid rules get 422 and nothing is stored. Publish validates again.
- **`/health` returns its own body.** It returns 503 when the database is down.
- **Admin routes use a 5 MB body limit.** A 500-rule set can pass the 256 KB default.
- **Admin routes have no authentication.** This is an assessment cut.
- **Idempotency key is required on publish, visit, redeem, confirm, and cancel.** Missing or blank keys return HTTP 400 `IDEMPOTENCY_KEY_REQUIRED`. Reusing a key with a different body returns HTTP 409 `IDEMPOTENCY_KEY_REUSED`. A failed request rolls back its key row, so failures are not cached.

## Consistency and redemption

- **Atomic snapshot activation per replica with bounded propagation (not simultaneous global cutover).** Publish is one transaction (`FOR UPDATE` on `system_config`) plus `NOTIFY`. Each replica loads, verifies, compiles, and swaps one immutable snapshot reference. A `1 s` poll is the fallback. Every quote uses one complete immutable version (never mixing versions); across replicas, propagation is bounded and unavailable replicas converge on reconnect.
- **A snapshot swaps only for a strictly higher version.**
- **Quote `asOf` uses the app clock.** It is stored in the quote context, so replay does not query again. Claim windows use the database clock.
- **Client `visitsThisMonth` and `asOf` are ignored** unless `TRUST_CLIENT_CONTEXT=true`.
- **Lock order differs by path.** Redeem: quote, state rows (sorted), claims. Confirm and cancel: order, then state rows and claims. Expiry worker: state rows, claims, then orders (re-checks the claim). A deadlock is possible. Rejected: one global order (needs the order row locked first in the worker, more code).
- **Redeem, confirm, cancel and each expiry batch retry once on deadlock (40P01).** The reprice loop locks state rows step by step, so a deadlock is possible in theory. A second deadlock returns 500. Rejected: lock all candidate rules first (more locks, more code).
- **Migrations and seed run under an advisory lock.** Two replicas can start together.
- **Publish and seed hash** is sha256 of canonical JSON of the rules sorted by ID.

## Load test

- **Profile:** 30 lines, 500 generated rules, 5000 products, 300 carts, 200 rps, 30 s, one replica.
- **Catalog size sets density.** With 3000 products, the single process collapsed. Both results are kept in the project notes.
- **Percentiles come from per-response times.** autocannon has no p95.
- **Historical pre-optimization result:** An early in-process run before the tighter order bound and worker pool measured p95 144.7 ms (50 ms target missed). See `docs/design.md` and `docs/load-results.txt` for the current post-remediation benchmark.
- **Functional tests start two real processes** on ports 25331 and 25332. Each test publishes its own version. It does not assume version numbers.
