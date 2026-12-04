import { makeReplica, publishRules, quoteBody } from './setup/env.js';

const V = '/api/v1/visits';
const Q = '/api/v1/quotes';

describe('visit ingestion and Nth-visit promotion end-to-end flow', () => {
  let r;
  let api;
  let keySeq = 0;
  const nextKey = () => `visit-key-${++keySeq}`;
  const postVisit = (body, key = nextKey()) => (
    key === null ? api.post(V).send(body) : api.post(V).set('Idempotency-Key', key).send(body)
  );
  const capQuote = (customerId, branchId = 'B1') => api.post(Q).send(quoteBody({
    customerId,
    branchId,
    cart: { lines: [{ lineId: 'L1', productId: 'CAP', categoryId: 'ACC', quantity: 1, unitPriceMinor: 1000 }] },
  }));

  beforeAll(async () => {
    r = await makeReplica({ reset: true, poolMax: 10 });
    api = r.api();
    await publishRules(api, [
      {
        id: 'NTH3',
        name: '3rd visit 50% off cap',
        type: 'NTH_VISIT',
        effectType: 'ITEM_PERCENT',
        priority: 10,
        active: true,
        stackable: false,
        conditions: { productIds: ['CAP'], visit: { nth: 3 } },
        effect: { basisPoints: 5000 },
      },
    ]);
  });

  beforeEach(async () => {
    await r.pool.query('TRUNCATE idempotency_keys, visits, quotes CASCADE');
  });

  afterAll(() => r.close());

  test('record visits via API, persist in PostgreSQL, and apply Nth-visit promotion only at visit 3', async () => {
    const v1 = await postVisit({ customerId: 'CUST-NTH', branchId: 'B1' });
    expect(v1.status).toBe(201);
    expect(v1.body).toMatchObject({ customerId: 'CUST-NTH', branchId: 'B1', visitsThisMonth: 1 });

    const q1 = await capQuote('CUST-NTH');
    expect(q1.status).toBe(201);
    expect(q1.body.totalMinor).toBe(1000);
    expect(q1.body.trace.rejected).toContainEqual(expect.objectContaining({ rule: 'NTH3', reason: 'VISIT_REQUIREMENT_NOT_MET' }));

    const v2 = await postVisit({ customerId: 'CUST-NTH', branchId: 'B1' });
    expect(v2.body.visitsThisMonth).toBe(2);
    const q2 = await capQuote('CUST-NTH');
    expect(q2.body.totalMinor).toBe(1000);

    const v3 = await postVisit({ customerId: 'CUST-NTH', branchId: 'B1' });
    expect(v3.body.visitsThisMonth).toBe(3);

    const dbRows = await r.pool.query("SELECT customer_id, branch_id FROM visits WHERE customer_id = 'CUST-NTH' ORDER BY id");
    expect(dbRows.rows).toHaveLength(3);

    const q3 = await capQuote('CUST-NTH');
    expect(q3.body.totalMinor).toBe(500);
    expect(q3.body.trace.applied.map((a) => a.rule)).toEqual(['NTH3']);
  });

  test('duplicate visit submissions: same key replays without duplicate row; different body gives 409; missing key gives 400', async () => {
    const missing = await postVisit({ customerId: 'C-DUP', branchId: 'B1' }, null);
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');

    const first = await postVisit({ customerId: 'C-DUP', branchId: 'B1' }, 'dup-1');
    const replay = await postVisit({ customerId: 'C-DUP', branchId: 'B1' }, 'dup-1');
    expect(first.status).toBe(201);
    expect(replay.status).toBe(201);
    expect(replay.body).toEqual(first.body);

    const conflict = await postVisit({ customerId: 'C-DUP', branchId: 'B2' }, 'dup-1');
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');

    const count = await r.pool.query("SELECT count(*) AS n FROM visits WHERE customer_id = 'C-DUP'");
    expect(count.rows[0].n).toBe(1);
  });

  test('invalid customerId and branchId are rejected with 400 VALIDATION_ERROR', async () => {
    for (const bad of [
      { customerId: '', branchId: 'B1' },
      { customerId: 'BAD#ID', branchId: 'B1' },
      { customerId: 'C1', branchId: 'BAD:BRANCH' },
      { customerId: 'C1', branchId: '' },
      { customerId: 'C1' },
    ]) {
      const res = await postVisit(bad);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('visits across different branches are persisted with branch_id and counted for customer monthly visits', async () => {
    await postVisit({ customerId: 'C-BR', branchId: 'BR-NORTH' });
    await postVisit({ customerId: 'C-BR', branchId: 'BR-SOUTH' });
    await postVisit({ customerId: 'C-BR', branchId: 'BR-EAST' });

    const rows = (await r.pool.query("SELECT branch_id FROM visits WHERE customer_id = 'C-BR' ORDER BY id")).rows;
    expect(rows.map((x) => x.branch_id)).toEqual(['BR-NORTH', 'BR-SOUTH', 'BR-EAST']);

    const q = await capQuote('C-BR', 'BR-EAST');
    expect(q.body.totalMinor).toBe(500);
    expect(q.body.trace.applied.map((a) => a.rule)).toEqual(['NTH3']);
  });

  test('historical visits in previous months are preserved without inflating current month count', async () => {
    const now = new Date();
    const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15, 12, 0, 0)).toISOString();
    await postVisit({ customerId: 'C-HIST', branchId: 'B1', visitedAt: prevMonth });
    await postVisit({ customerId: 'C-HIST', branchId: 'B1', visitedAt: prevMonth });
    await postVisit({ customerId: 'C-HIST', branchId: 'B1' });

    const totalRows = (await r.pool.query("SELECT count(*) AS n FROM visits WHERE customer_id = 'C-HIST'")).rows[0].n;
    expect(totalRows).toBe(3);

    const q = await capQuote('C-HIST');
    expect(q.body.totalMinor).toBe(1000);
    expect(q.body.trace.rejected).toContainEqual(expect.objectContaining({ rule: 'NTH3', reason: 'VISIT_REQUIREMENT_NOT_MET' }));
  });

  test('concurrent visit submissions: distinct keys record all; parallel retries with one key record once', async () => {
    const distinct = await Promise.all(
      Array.from({ length: 10 }, (_, i) => postVisit({ customerId: 'C-CONC', branchId: 'B1' }, `conc-v-${i}`)),
    );
    expect(distinct.every((x) => x.status === 201)).toBe(true);
    expect((await r.pool.query("SELECT count(*) AS n FROM visits WHERE customer_id = 'C-CONC'")).rows[0].n).toBe(10);

    const retries = await Promise.all(
      Array.from({ length: 10 }, () => postVisit({ customerId: 'C-CONC-DUP', branchId: 'B1' }, 'conc-same-key')),
    );
    expect(retries.every((x) => x.status === 201)).toBe(true);
    expect(new Set(retries.map((x) => x.body.visitId)).size).toBe(1);
    expect((await r.pool.query("SELECT count(*) AS n FROM visits WHERE customer_id = 'C-CONC-DUP'")).rows[0].n).toBe(1);
  });
});
