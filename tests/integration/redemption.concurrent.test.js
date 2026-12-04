import { makeReplica, onceItemPercent, publishRules, quoteBody } from './setup/env.js';

// Two app instances with separate pools stand in for two replicas: only the database can serialize them.
describe('200 concurrent redemptions of a once-per-30-days offer', () => {
  let a;
  let b;
  beforeAll(async () => {
    a = await makeReplica({ reset: true, poolMax: 10 });
    b = await makeReplica({ poolMax: 10 });
    await publishRules(a.api(), [onceItemPercent('ONCE_A', 'SHIRT', 4000)]);
    await b.runtime.snapshots.refresh();
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });

  test('exactly one order keeps the rule; 199 are repriced with the reason', async () => {
    const quotes = [];
    for (let batch = 0; batch < 10; batch++) {
      const res = await Promise.all(Array.from({ length: 20 }, (_, i) => (batch % 2 ? a : b).api().post('/api/v1/quotes')
        .send(quoteBody({ customerId: 'CUST-RACE', branchId: `BR-${batch * 20 + i}` }))));
      res.forEach((x) => quotes.push(x.body.quoteId));
    }
    expect(new Set(quotes).size).toBe(200);

    const results = await Promise.all(quotes.map((id, i) => (i % 2 ? a : b).api().post(`/api/v1/quotes/${id}/redeem`).set('Idempotency-Key', `conc-${i}`)));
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

    const q = (sql) => a.pool.query(sql).then((x) => x.rows);
    expect(await q('SELECT count(*) AS n FROM orders')).toEqual([{ n: 200 }]);
    expect(await q("SELECT order_id, status FROM promotion_claims")).toEqual([{ order_id: winners[0].body.orderId, status: 'PENDING' }]);
    expect(await q("SELECT pending_order_id FROM customer_promotion_state")).toEqual([{ pending_order_id: winners[0].body.orderId }]);
    expect(await q('SELECT count(*) AS n FROM orders WHERE requires_customer_acceptance')).toEqual([{ n: 199 }]);
  }, 60000);
});
