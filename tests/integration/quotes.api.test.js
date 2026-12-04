import { itemPercent, makeReplica, publishRules, quoteBody } from './setup/env.js';

const Q = '/api/v1/quotes';

describe('quotes API', () => {
  let r;
  let dbDown = false;
  const sqlSeen = [];
  const spyPool = (pool) => ({
    query: (sql, ...rest) => {
      if (dbDown) return Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
      sqlSeen.push(typeof sql === 'string' ? sql : sql.text);
      return pool.query(sql, ...rest);
    },
    connect: (...a) => pool.connect(...a),
  });

  beforeAll(async () => {
    // Slow poll and no LISTEN: the only system_config reads are the ones the test triggers.
    r = await makeReplica({ reset: true, listen: false, config: { POLL_MS: '60000' }, wrapPool: spyPool });
    await publishRules(r.api(), [
      itemPercent('SHIRT_40', 'SHIRT', 4000, { priority: 20 }),
      { id: 'NTH3', name: 'n', type: 'NTH_VISIT', effectType: 'ITEM_PERCENT', priority: 5, active: true, stackable: false, conditions: { productIds: ['CAP'], visit: { nth: 3 } }, effect: { basisPoints: 5000 } },
    ]);
  });
  afterAll(() => r.close());

  test('returns the spec 10.3 shape and stores the quote', async () => {
    const res = await r.api().post(Q).send(quoteBody());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      quoteId: expect.any(String), ruleSetVersion: 1, currency: 'INR', subtotalMinor: 4000, discountMinor: 1600, totalMinor: 2400,
    });
    expect(res.body.lines[0]).toMatchObject({ lineId: 'L1', unitIds: ['L1#1', 'L1#2'], grossMinor: 4000, discountMinor: 1600, netMinor: 2400 });
    expect(res.body.trace.applied[0]).toMatchObject({ rule: 'SHIRT_40', savingMinor: 1600 });
    const got = await r.api().get(`${Q}/${res.body.quoteId}`);
    expect(got.status).toBe(200);
    expect(got.body.totalMinor).toBe(2400);
    expect((await r.pool.query('SELECT rule_version, total_minor FROM quotes WHERE id = $1', [res.body.quoteId])).rows[0]).toEqual({ rule_version: 1, total_minor: 2400 });
  });

  test('bad input gives 400, currency mismatch 422, unknown id 404', async () => {
    const bad = quoteBody();
    bad.cart.lines[0].quantity = 0;
    const res = await r.api().post(Q).send(bad);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: [{ path: 'cart.lines[0].quantity' }] });
    const cur = await r.api().post(Q).send(quoteBody({ currency: 'USD' }));
    expect(cur.status).toBe(422);
    expect(cur.body.error.code).toBe('CURRENCY_MISMATCH');
    expect((await r.api().get(`${Q}/00000000-0000-4000-8000-000000000000`)).status).toBe(404);
    expect((await r.api().get(`${Q}/nope`)).status).toBe(404);
  });

  test('the quote path never reads system_config', async () => {
    sqlSeen.length = 0;
    for (let i = 0; i < 5; i++) await r.api().post(Q).send(quoteBody());
    expect(sqlSeen.length).toBeGreaterThan(0);
    expect(sqlSeen.filter((s) => /system_config/i.test(s))).toEqual([]);
  });

  test('Nth-visit rules use the visits table; client counts are ignored by default', async () => {
    const cap = (n) => quoteBody({ customerId: 'V1', customerContext: { visitsThisMonth: n }, cart: { lines: [{ lineId: 'L1', productId: 'CAP', categoryId: 'ACC', quantity: 1, unitPriceMinor: 1000 }] } });
    const visit = (day) => r.pool.query("INSERT INTO visits (customer_id, branch_id, visited_at) VALUES ('V1', 'B1', date_trunc('month', now() AT TIME ZONE 'UTC') + $1 * interval '1 day')", [day]);
    await visit(1);
    await visit(1);
    const two = await r.api().post(Q).send(cap(3)); // client claims 3, table says 2
    expect(two.body.totalMinor).toBe(1000);
    expect(two.body.trace.rejected[0]).toMatchObject({ rule: 'NTH3', reason: 'VISIT_REQUIREMENT_NOT_MET' });
    await visit(1);
    const three = await r.api().post(Q).send(cap(0));
    expect(three.body.totalMinor).toBe(500);
    const stored = await r.api().get(`${Q}/${three.body.quoteId}`);
    expect(stored.body.context.visitsThisMonth).toBe(3);
  });

  test('a cart over the candidate limit gives 422 PRICING_COMPLEXITY_EXCEEDED', async () => {
    const tight = await makeReplica({ listen: false, config: { MAX_CANDIDATES: '1' } });
    const body = quoteBody({ cart: { lines: [
      { lineId: 'L1', productId: 'SHIRT', categoryId: 'A', quantity: 1, unitPriceMinor: 1000 },
      { lineId: 'L2', productId: 'SHIRT', categoryId: 'A', quantity: 1, unitPriceMinor: 2000 },
    ] } });
    const res = await tight.api().post(Q).send(body);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRICING_COMPLEXITY_EXCEEDED');
    await tight.close();
  });

  test('503 when the database is down; nothing is claimed saved', async () => {
    dbDown = true;
    const res = await r.api().post(Q).send(quoteBody());
    dbDown = false;
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DATABASE_UNAVAILABLE');
  });
});
