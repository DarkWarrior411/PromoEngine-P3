import { createPool } from '../../src/db/pool.js';
import { resetDb, testDatabaseUrl } from '../integration/setup/test-db.js';
import { onceItemPercent, quoteBody } from '../integration/setup/env.js';
import { http, publish, startReplicas, waitForVersion } from './setup/replicas.js';

// Two real server processes: only PostgreSQL can serialize them.
describe('200 concurrent redemptions across two replica processes', () => {
  let pool;
  let replicas;
  beforeAll(async () => {
    pool = createPool(testDatabaseUrl(), { max: 3 });
    await resetDb(pool);
    replicas = await startReplicas();
    const pub = await publish(replicas.urls[0], [onceItemPercent('ONCE_A', 'SHIRT', 4000)]);
    await waitForVersion(replicas.urls, pub.version);
  }, 60000);
  afterAll(async () => {
    await replicas?.stop();
    await pool.end();
  });

  const post = (i, path, headers) => http(replicas.urls[i % 2], 'POST', path, undefined, headers);

  test('replicas are separate processes', () => {
    expect(new Set(replicas.pids).size).toBe(2);
  });

  test('exactly one order keeps the rule; 199 are repriced with the reason', async () => {
    const quotes = await Promise.all(Array.from({ length: 200 }, (_, i) =>
      http(replicas.urls[i % 2], 'POST', '/quotes', quoteBody({ customerId: 'CUST-RACE', branchId: `BR-${i}` }))));
    expect(quotes.every((q) => q.status === 201)).toBe(true);
    const ids = quotes.map((q) => q.body.quoteId);
    expect(new Set(ids).size).toBe(200);

    const results = await Promise.all(ids.map((id, i) => post(i, `/quotes/${id}/redeem`, { 'idempotency-key': `race-${i}` })));
    expect(results.every((x) => x.status === 201)).toBe(true);
    const winners = results.filter((x) => !x.body.requiresCustomerAcceptance);
    const losers = results.filter((x) => x.body.requiresCustomerAcceptance);
    expect(winners).toHaveLength(1);
    expect(winners[0].body.totalMinor).toBe(2400);
    expect(losers).toHaveLength(199);
    for (const l of losers) {
      expect(l.body.totalMinor).toBe(4000);
      expect(l.body.trace.rejected).toContainEqual(expect.objectContaining({ rule: 'ONCE_A', reason: 'CUSTOMER_LIMIT_UNAVAILABLE' }));
    }
    const q = (sql) => pool.query(sql).then((x) => x.rows);
    expect(await q('SELECT count(*) AS n FROM orders')).toEqual([{ n: 200 }]);
    expect(await q('SELECT order_id, status FROM promotion_claims')).toEqual([{ order_id: winners[0].body.orderId, status: 'PENDING' }]);
    expect(await q('SELECT pending_order_id FROM customer_promotion_state')).toEqual([{ pending_order_id: winners[0].body.orderId }]);
  }, 120000);

  test('50 parallel retries with one idempotency key across both replicas make one order', async () => {
    const quote = await http(replicas.urls[0], 'POST', '/quotes', quoteBody({ customerId: 'CUST-IDEM', branchId: 'B-IDEM' }));
    const res = await Promise.all(Array.from({ length: 50 }, (_, i) => post(i, `/quotes/${quote.body.quoteId}/redeem`, { 'idempotency-key': 'K-1' })));
    expect(new Set(res.map((r) => r.body.orderId)).size).toBe(1);
    expect(res.every((r) => r.status === 201)).toBe(true);
    const n = await pool.query('SELECT count(*) AS n FROM orders WHERE customer_id = $1', ['CUST-IDEM']);
    expect(n.rows[0].n).toBe(1);
  }, 60000);
});
