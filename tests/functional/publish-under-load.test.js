import { createPool } from '../../src/db/pool.js';
import { resetDb, testDatabaseUrl } from '../integration/setup/test-db.js';
import { itemPercent, quoteBody } from '../integration/setup/env.js';
import { validateRuleSet } from '../../src/services/pricing/rule-validator.js';
import { compileRuleSet } from '../../src/services/pricing/rule-compiler.js';
import { normalizeResult, priceCart } from '../../src/services/pricing/pricing-engine.js';
import { http, publish, startReplicas, waitForVersion } from './setup/replicas.js';

const rulesFor = (sfx, shirtBp) => [
  itemPercent(`SHIRT${sfx}`, 'SHIRT', shirtBp),
  itemPercent(`CAP${sfx}`, 'CAP', 2000),
  itemPercent(`SOCK${sfx}`, 'SOCK', 500),
];
const body = (i) => quoteBody({
  customerId: `C-${i}`, branchId: `B-${i}`,
  cart: { lines: [
    { lineId: 'L1', productId: 'SHIRT', categoryId: 'APPAREL', quantity: 2, unitPriceMinor: 2000 },
    { lineId: 'L2', productId: 'CAP', categoryId: 'APPAREL', quantity: 1, unitPriceMinor: 1000 },
  ] },
});

// Expected result from the pure engine for one rule version.
const compiledFor = (rules, version) => compileRuleSet({ ruleSetId: `v${version}`, version, contentHash: `h${version}`, rules: validateRuleSet(rules).rules });
const ctx = { asOf: '2026-12-04T10:00:00.000Z', visitsThisMonth: null, unavailableRuleIds: [] };
const expectedTotal = (compiled, i) => normalizeResult(priceCart({
  compiled, cart: body(i).cart, context: ctx, limits: { MAX_CANDIDATES: 5000, MAX_SEARCH_NODES: 1_000_000 }, currency: 'INR',
})).totalMinor;

describe('publish a new rule version under quote load, two replica processes', () => {
  let pool;
  let replicas;
  let urls;
  beforeAll(async () => {
    pool = createPool(testDatabaseUrl(), { max: 3 });
    await resetDb(pool);
    replicas = await startReplicas();
    urls = replicas.urls;
  }, 60000);
  afterAll(async () => {
    await replicas?.stop();
    await pool.end();
  });

  test('quotes are wholly old or wholly new; both replicas converge; v1 replays match', async () => {
    const r1 = rulesFor('_V1', 1000);
    const r2 = rulesFor('_V2', 4000);
    const comp = {};
    const v1 = (await publish(urls[0], r1)).version;
    await waitForVersion(urls, v1);
    comp[v1] = compiledFor(r1, v1);

    const seen = [];
    let n = 0;
    let stop = false;
    const worker = async (w) => {
      while (!stop) {
        const i = n++;
        const res = await http(urls[(i + w) % 2], 'POST', '/quotes', body(i));
        seen.push({ i, res });
      }
    };
    const workers = Array.from({ length: 8 }, (_, w) => worker(w));
    while (seen.length < 200) await new Promise((r) => setTimeout(r, 10));

    const v2 = (await publish(urls[1], r2)).version; // publish mid-traffic through the other replica
    comp[v2] = compiledFor(r2, v2);
    await waitForVersion(urls, v2);
    stop = true;
    await Promise.all(workers);

    // After the barrier, 50 quotes per replica must use v2.
    const post = await Promise.all(urls.flatMap((u, k) => Array.from({ length: 50 }, (_, j) => {
      const i = 100000 + k * 50 + j;
      return http(u, 'POST', '/quotes', body(i)).then((res) => ({ i, res }));
    })));
    for (const { res } of post) expect(res.body.ruleSetVersion).toBe(v2);

    const v1Quotes = [];
    for (const { i, res } of [...seen, ...post]) {
      expect(res.status).toBe(201);
      const ver = res.body.ruleSetVersion;
      expect([v1, v2]).toContain(ver);
      const sfx = ver === v1 ? '_V1' : '_V2';
      const ruleIds = [...res.body.trace.applied.map((a) => a.rule), ...res.body.trace.rejected.map((a) => a.rule)];
      expect(ruleIds.length).toBeGreaterThan(0);
      for (const id of ruleIds) expect(id.endsWith(sfx)).toBe(true); // never a mix of versions
      expect(res.body.totalMinor).toBe(expectedTotal(comp[ver], i));
      if (ver === v1) v1Quotes.push(res.body.quoteId);
    }
    expect(v1Quotes.length).toBeGreaterThanOrEqual(200);

    const replays = await Promise.all(v1Quotes.slice(0, 200).map((id, k) => http(urls[k % 2], 'GET', `/quotes/${id}/replay`)));
    for (const rep of replays) {
      expect(rep.body.matchesOriginal).toBe(true);
      expect(rep.body.ruleSetVersion).toBe(v1);
    }
  }, 120000);
});
