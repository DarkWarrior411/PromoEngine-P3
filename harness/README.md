# harness/

Test tooling. `src/` never imports this folder.

- `golden-carts.json` — 40 carts written for this project. They are not an Aptos file. G01-G08 are the greedy-failure cases.
- `run-golden.js` (`npm run harness`) — runs every golden cart, checks the invariants, compares with the oracle.
- `invariant-checker.js` — the pure invariants of spec 13.2.
- `oracle.js`, `greedy-baseline.js` — brute-force solver and the greedy baseline.
- `generate-carts.js` — seeded rule and cart generator. Example: `node harness/generate-carts.js --seed 1 --count 5 --lines 30 --rules 500 --products 5000`.
  `--products` is the catalog size. A smaller catalog gives more rules per product and slower pricing.
- `load-test.js` (`npm run load`) — publishes a generated rule set, then sends `POST /quotes` at a fixed rate with autocannon.
  Needs a running app. Options: `--urls a,b --rate 200 --duration 30 --seed 1 --rules 500 --lines 30 --products 5000`.
  It prints p50/p95/p99, throughput, error counts and the machine. It exits 1 on any non-2xx, error, timeout or incomplete body.
  The result is also written to `temp/promoengine/load-results.txt`.

Start the app: `npm run dev:db`, then in another shell set `DATABASE_URL` (printed by `dev:db`) and run `npm start`.
