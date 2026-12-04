# PromoEngine

PromoEngine is a promotion and pricing service. It is project P3 of the Aptos assessment.
Repository: https://github.com/DarkWarrior411/PromoEngine-P3
It takes a cart and returns the lowest valid total. It also returns a trace that explains each choice.

## What it does

- It prices a cart with an exact branch and bound search. It does not use a greedy method.
- It supports five effect types: item percent, item fixed, buy X get Y (`CHEAPEST` strictly selects the cheapest eligible remaining get-unit(s), exploring only equal-price boundary ties), bundle price (produces no discount and is not applied when `bundlePriceMinor >= qualifying bundle gross`), and order threshold.
  Two wrapper types add customer conditions: Nth visit (`visit.nth` integer `1..10000`, trusting client `visitsThisMonth` only when `TRUST_CLIENT_CONTEXT=true`) and once per 30 days.
- Quote traces include `applied`, `rejected`, and `notApplicableCount` (count of active rules excluded before candidate generation because their item or order-scope selectors do not match the cart, without double-counting `rejected`).
- Mutating endpoints (`publish`, `redeem`, `confirm`, `cancel`) require an `Idempotency-Key` header (1–200 chars; missing/blank returns HTTP 400 `IDEMPOTENCY_KEY_REQUIRED`; body mismatch returns HTTP 409 `IDEMPOTENCY_KEY_REUSED`).
- It splits order discounts with the largest remainder method. The parts always add up to the total.
- Admins publish immutable rule versions. Each replica swaps to the new version in one atomic step.
- A quote stores its rule version and context. A replay gives the same result.
- Redemption reserves, confirms, or cancels a promotion claim. The 30-day limit holds across replicas.

There is no UI. The API is JSON over HTTP under `/api/v1`.

## Stack and prerequisites

- Node.js 22 or newer. ES modules.
- Express 5, `pg` 8, Zod 3. No ORM.
- PostgreSQL 16.
- Jest 29 and Supertest for tests. ESLint 9 for lint.
- Docker is optional (see "Docker" below).

## Setup

```
npm ci
```

The repo keeps the npm cache in `.npm-cache/` (see `.npmrc`).

### Environment variables

The app reads these variables. Only `DATABASE_URL` is required.

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | none | PostgreSQL connection string |
| `PORT` | 3001 | HTTP port |
| `REPLICA_ID` | local | Name of this replica (shown in `/health`) |
| `LOG_LEVEL` | info | debug, info, warn, error, silent |
| `CURRENCY`, `CURRENCY_EXPONENT` | INR, 2 | A quote with another currency gets 422 |
| `PG_POOL_MAX` | 10 | Pool size |
| `PRICING_WORKERS` | cores - 1 | Pricing threads. 0 prices in-process |
| `POLL_MS` | 1000 | Fallback poll of the active version |
| `QUOTE_TTL_MINUTES` | 30 | Quote lifetime |
| `CLAIM_TTL_SECONDS` | 900 | Lifetime of a pending claim |
| `EXPIRY_INTERVAL_MS` | 30000 | Claim expiry worker period |
| `TRUST_CLIENT_CONTEXT` | false | Accept `visitsThisMonth` and `asOf` from the client |
| `MAX_LINES`, `MAX_QTY_PER_LINE`, `MAX_UNITS` | 100, 1000, 500 | Cart limits |
| `MAX_UNIT_PRICE_MINOR` | 10000000000 | Unit price limit |
| `MAX_RULES`, `MAX_CANDIDATES` | 2000, 5000 | Rule and candidate limits |
| `MAX_SEARCH_NODES` | 1000000 | Search limit. A cart over the limit gets 422 |
| `BODY_LIMIT`, `ADMIN_BODY_LIMIT` | 256kb, 5mb | JSON body limits |

The app does not load `.env` directly. Docker Compose works out of the box without a `.env` file (`POSTGRES_PASSWORD` defaults to `promo_local_pw` for local assessment only); you can optionally copy `.env.example` to `.env` to override it with a URL-safe password. For local development without Docker, set `DEV_PG_PASSWORD` in the shell before running `npm run dev:db`.

## Run without Docker

```
npm run dev:db
```

Set `DEV_PG_PASSWORD` before this command. It starts a local PostgreSQL from `node_modules` (data in `data/pg`) and prints a `DATABASE_URL` using that password.
Do not run it as Windows Administrator. `initdb` refuses to run there.
In a second shell, set `DATABASE_URL` and start the app:

```
npm start
```

The server runs migrations and seeds a first rule set when the database is empty.
It does this under an advisory lock, so two replicas can start together.
There is no separate migration step.

## Docker

### Start without additional setup

```
docker compose up --build
```

This starts one PostgreSQL 16 (`db` with persistent `pgdata` volume) and two app replicas (`app1` on port `3001`, `app2` on port `3002`).

- A `.env` file is **not** mandatory for local Docker Compose startup (`POSTGRES_PASSWORD` defaults to `promo_local_pw`).
- That default is suitable only for local assessment and development; production deployments should supply a strong URL-safe `POSTGRES_PASSWORD` (e.g., via `.env`).
- **Docker Compose was independently verified end-to-end** (health checks, cross-replica convergence, quote/replay/redeem/confirm/cancel, `app2` restart, rapid publish ordering with unavailable-replica recovery, and persistent database state across `docker compose down` / `up -d`).

### Health checks

```
curl http://localhost:3001/api/v1/health
curl http://localhost:3002/api/v1/health
```

Both replicas return HTTP `200` with their respective `replicaId` (`app1` / `app2`) and active snapshot version.

### Shutdown

```
docker compose down
```

(`docker compose down` preserves the persistent `pgdata` PostgreSQL volume; avoid `docker compose down -v` unless you intend to wipe database state.)

## API examples

Set `B=http://localhost:3001/api/v1`. Admin routes have no authentication. Do not expose them.

Publish a rule set (create, put rules, validate, publish):

```
curl -X POST $B/admin/rule-sets -H 'content-type: application/json' -d '{"name":"spring"}'
curl -X PUT  $B/admin/rule-sets/<id>/rules -H 'content-type: application/json' \
  -d '{"rules":[{"id":"R1","name":"10 off shirts","type":"ITEM_PERCENT","priority":10,"active":true,"stackable":false,"conditions":{"productIds":["SHIRT"]},"effect":{"basisPoints":1000}}]}'
curl -X POST $B/admin/rule-sets/<id>/validate
curl -X POST $B/admin/rule-sets/<id>/publish -H 'Idempotency-Key: pub-1'
```

Record a customer visit (for `NTH_VISIT` rules, requires `Idempotency-Key`):

```
curl -X POST $B/visits -H 'content-type: application/json' -H 'Idempotency-Key: v-1' \
  -d '{"customerId":"C1","branchId":"B1"}'
```

Quote (a quote never takes a claim):

```
curl -X POST $B/quotes -H 'content-type: application/json' -d '{
  "customerId":"C1","branchId":"B1",
  "cart":{"lines":[{"lineId":"L1","productId":"SHIRT","categoryId":"APPAREL","quantity":2,"unitPriceMinor":2000}]}}'
```

Read and replay a quote:

```
curl $B/quotes/<quoteId>
curl $B/quotes/<quoteId>/replay
```

Redeem, confirm, cancel, refund preview:

```
curl -X POST $B/quotes/<quoteId>/redeem -H 'Idempotency-Key: r-1'
curl -X POST $B/orders/<orderId>/confirm -H 'Idempotency-Key: c-1'
curl -X POST $B/orders/<orderId>/cancel -H 'Idempotency-Key: x-1'
curl -X POST $B/orders/<orderId>/refund-preview -H 'content-type: application/json' -d '{"unitIds":["L1#1"]}'
```

Health: `GET $B/health` returns the replica ID and the active snapshot version. It returns 503 when the database is down.

## Tests

| Command | What it runs | Needs PostgreSQL |
|---|---|---|
| `npm test` | unit and integration | integration only |
| `npm run test:unit` | unit | no |
| `npm run test:integration` | integration | yes |
| `npm run test:functional` | two real replica processes | yes |
| `npm run harness` | 40 golden carts, invariants, oracle check | no |
| `npm run lint` | ESLint | no |

The tests never read `DATABASE_URL`, because they wipe their database. Set `TEST_DATABASE_URL` to use your own PostgreSQL.
Its database name must end in `_test`, or the run stops. If it is not set, the tests start `embedded-postgres` in `temp/pg-test/`.
That needs no Docker. If a killed run keeps port 25329, set `TEST_PG_PORT` to another port. Test ports are 25329 to 25332. (Windows reserves 54309 to 54408.)
Single test: `npx jest tests/units/optimizer.test.js -t "name"`.

Final run results are in `docs/release-checklist.md`.

## Harness and load test

The `harness/` folder is test tooling. `src/` never imports it. See `harness/README.md`.
The 40 golden carts were written for this project. They are not an Aptos file.

```
npm run load
```

The app must run first. The profile is 30 lines per cart, 500 rules, 5000 products, 200 requests per second for 30 s, one replica.
For two replicas, start two servers (ports 25331 and 25332, same database). Then run `npm run load -- --urls http://localhost:25331,http://localhost:25332`. The rate is split between the replicas.

Measured result (`docs/load-results.txt`, post-optimization single replica, 30 s):

| Metric | Value |
|---|---|
| Responses | 6069 |
| Throughput | 202.3 rps (target 200) |
| p50 | 19.30 ms |
| p95 | 70.15 ms (target 50 ms UNMET on 4-vCPU single-replica run) |
| p99 | 180.06 ms |
| max | 626.04 ms |
| Errors, timeouts, non-2xx | 0 |

Profiling (`node harness/profile-quote.mjs`) shows pure `priceCart()` takes `0.36 ms` (p50) and `1.13 ms` (p95) on 30-line / 500-rule carts; the bottleneck at 200 rps on this 4-vCPU machine (`12th Gen Intel(R) Core(TM) i7-12650H x4, 15.7 GiB, win32, node v22.20.0`, CPU `66.7%`, Mem `13,808/16,052 MiB`) is synchronous PostgreSQL `INSERT INTO quotes` WAL flush contention shared with `embedded-postgres` and `autocannon`. Next optimization: decouple/batch non-financial quote persistence (`synchronous_commit = off` or async quote writer) and separate DB/load-generator hosts. Details are in `docs/design.md`.

## Known limits and scope cuts

- `stackable: true` is valid only on order-threshold rules. A quote uses at most one order rule.
  Item rules do not stack with each other. An item rule with `stackable: true` fails validation (`STACKING_NOT_SUPPORTED_FOR_TYPE`).
- A cart with too large a search gets 422 (`ComplexityError`) after `MAX_SEARCH_NODES` nodes.
  The service never returns a best-so-far price. Dense carts can hit this limit.
- Dense catalogs (for example 300 products, 500 rules) still hit the node limit and return 422.
- Docker Compose deployment verified (`docker compose up --build -d`, `app1` on `3001`, `app2` on `3002`, persistent `pgdata` volume).
- The load test ran on two local processes, not on Docker Compose.
- Quote `asOf` uses the app clock. Claim windows use the database clock.
- Consistency model: immutable rule snapshots with **atomic activation within each replica and bounded propagation** (not simultaneous global cutover). Each quote reads `snapshots.current()` once and stores `rule_set_version`, so a quote never mixes versions. Replicas learn of new versions via PostgreSQL `LISTEN/NOTIFY` plus a `1 s` fallback poll, preserve monotonic ordering (`active.version > snap.version`), and recover on reconnect if temporarily unavailable.
- One currency per deployment. No multi-currency.
- No authentication. Admin routes are open. There is no UI.
- A redeem can hit a deadlock in theory. It retries once. A second deadlock returns 500. It was not seen in tests.

## With another week

- Make the optimizer bound aware of exclusivity groups. This should cut nodes on dense carts.
- Decouple or batch non-financial quote persistence (`synchronous_commit = off` or async quote writer) to meet `< 50 ms` p95 on 4-vCPU hosts.
- Add item stacking with a clear order of effects.
- Add authentication for admin routes.
- Add multi-currency.

More detail: `docs/design.md` and `docs/decisions.md`.
