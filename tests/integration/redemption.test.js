import { makeReplica, onceItemPercent, publishRules, quoteBody } from './setup/env.js';

const cart = (...products) => ({
  lines: products.map(([productId, quantity, price], i) => ({ lineId: `L${i + 1}`, productId, categoryId: 'C', quantity, unitPriceMinor: price })),
});
const SHIRT = ['SHIRT', 2, 2000];
const CAP = ['CAP', 1, 1000];

describe('redemption lifecycle', () => {
  let r;
  let api;
  let keySeq = 0;
  const nextKey = () => `k-${++keySeq}`;
  const quote = async (customerId, ...products) => (await api.post('/api/v1/quotes').send(quoteBody({ customerId, cart: cart(...products) }))).body;
  const redeem = (id, key = nextKey()) => (key === null ? api.post(`/api/v1/quotes/${id}/redeem`) : api.post(`/api/v1/quotes/${id}/redeem`).set('Idempotency-Key', key));
  const confirm = (id, key = nextKey()) => (key === null ? api.post(`/api/v1/orders/${id}/confirm`) : api.post(`/api/v1/orders/${id}/confirm`).set('Idempotency-Key', key));
  const cancel = (id, key = nextKey()) => (key === null ? api.post(`/api/v1/orders/${id}/cancel`) : api.post(`/api/v1/orders/${id}/cancel`).set('Idempotency-Key', key));
  const claims = async () => (await r.pool.query('SELECT promotion_id, status FROM promotion_claims ORDER BY id')).rows;
  const state = async (promo) => (await r.pool.query('SELECT * FROM customer_promotion_state WHERE promotion_id = $1', [promo])).rows[0];

  beforeAll(async () => {
    r = await makeReplica({ reset: true, poolMax: 10 });
    api = r.api();
    await publishRules(api, [
      onceItemPercent('ONCE_A', 'SHIRT', 4000, { priority: 20 }),
      onceItemPercent('ONCE_B', 'CAP', 5000, { priority: 10 }),
      { id: 'ORDER_1000', name: 'o', type: 'ORDER_THRESHOLD', priority: 1, active: true, stackable: false, conditions: { minimumSubtotalMinor: 3000, scope: { productIds: ['TEE'] } }, effect: { discountType: 'FIXED', amountMinor: 1000 } },
    ]);
  });
  beforeEach(async () => {
    await r.pool.query('TRUNCATE idempotency_keys, customer_promotion_state, promotion_claims, order_lines, orders, quotes CASCADE');
  });
  afterAll(() => r.close());

  test('win, confirm, then the same customer is repriced without the offer', async () => {
    const q1 = await quote('C1', SHIRT);
    const q2 = await quote('C1', SHIRT);
    expect(q1.totalMinor).toBe(2400);
    const won = await redeem(q1.quoteId);
    expect(won.status).toBe(201);
    expect(won.body).toMatchObject({ status: 'PENDING', totalMinor: 2400, originalTotalMinor: 2400, requiresCustomerAcceptance: false });
    expect(await claims()).toEqual([{ promotion_id: 'ONCE_A', status: 'PENDING' }]);
    expect((await state('ONCE_A')).pending_order_id).toBe(won.body.orderId);

    expect((await confirm(won.body.orderId)).body).toMatchObject({ status: 'CONFIRMED' });
    expect(await claims()).toEqual([{ promotion_id: 'ONCE_A', status: 'REDEEMED' }]);
    const st = await state('ONCE_A');
    expect(st.last_redeemed_at).not.toBeNull();
    expect(st.pending_order_id).toBeNull();

    const lost = await redeem(q2.quoteId);
    expect(lost.status).toBe(201); // not 409
    expect(lost.body).toMatchObject({ totalMinor: 4000, originalTotalMinor: 2400, requiresCustomerAcceptance: true });
    expect(lost.body.trace.rejected).toContainEqual(expect.objectContaining({
      rule: 'ONCE_A',
      reason: 'CUSTOMER_LIMIT_UNAVAILABLE',
      details: expect.stringMatching(/30-day limit/),
    }));
    expect((await claims()).filter((c) => c.status === 'PENDING')).toEqual([]);
    // The stored quote and its replay are untouched.
    const replay = await api.get(`/api/v1/quotes/${q2.quoteId}/replay`);
    expect(replay.body).toMatchObject({ matchesOriginal: true, totalMinor: 2400 });
    expect((await r.pool.query('SELECT total_minor FROM quotes WHERE id = $1', [q2.quoteId])).rows[0].total_minor).toBe(2400);
  });

  test('only the taken rule is removed when two restricted rules apply', async () => {
    const q1 = await quote('C2', SHIRT);
    const q2 = await quote('C2', SHIRT, CAP);
    await confirm((await redeem(q1.quoteId)).body.orderId);
    const res = await redeem(q2.quoteId);
    expect(res.body).toMatchObject({ requiresCustomerAcceptance: true, totalMinor: 4000 + 500 });
    expect(res.body.trace.applied.map((a) => a.rule)).toEqual(['ONCE_B']);
    expect(await claims()).toEqual([{ promotion_id: 'ONCE_A', status: 'REDEEMED' }, { promotion_id: 'ONCE_B', status: 'PENDING' }]);
  });

  test('the 30-day window is checked with the DB clock', async () => {
    const q = await quote('C3', SHIRT);
    await r.pool.query("INSERT INTO customer_promotion_state (customer_id, promotion_id, last_redeemed_at) VALUES ('C3', 'ONCE_A', now() - interval '29 days')");
    expect((await redeem(q.quoteId)).body.requiresCustomerAcceptance).toBe(true);
    await r.pool.query('TRUNCATE orders, promotion_claims CASCADE');
    await r.pool.query("UPDATE customer_promotion_state SET last_redeemed_at = now() - interval '31 days', pending_order_id = NULL");
    const again = await redeem(q.quoteId);
    expect(again.body.requiresCustomerAcceptance).toBe(false);
  });

  test('cancel releases the claim so another quote can win', async () => {
    const q1 = await quote('C4', SHIRT);
    const q2 = await quote('C4', SHIRT);
    const o1 = (await redeem(q1.quoteId)).body.orderId;
    expect((await cancel(o1)).body.status).toBe('CANCELLED');
    expect(await claims()).toEqual([{ promotion_id: 'ONCE_A', status: 'CANCELLED' }]);
    expect((await state('ONCE_A')).pending_order_id).toBeNull();
    expect((await redeem(q2.quoteId)).body.requiresCustomerAcceptance).toBe(false);
  });

  test('state errors give 409; unknown ids 404', async () => {
    const q = await quote('C5', SHIRT);
    const o = (await redeem(q.quoteId)).body.orderId;
    expect((await redeem(q.quoteId)).body.error.code).toBe('ORDER_ALREADY_EXISTS');
    await cancel(o);
    expect((await confirm(o)).status).toBe(409);
    const q2 = await quote('C5', SHIRT);
    const o2 = (await redeem(q2.quoteId)).body.orderId;
    await confirm(o2);
    expect((await cancel(o2)).status).toBe(409);
    expect((await confirm('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await redeem('00000000-0000-4000-8000-000000000000')).status).toBe(404);
    const old = await quote('C5', CAP);
    await r.pool.query("UPDATE quotes SET created_at = now() - interval '31 minutes' WHERE id = $1", [old.quoteId]);
    expect((await redeem(old.quoteId)).body.error.code).toBe('QUOTE_EXPIRED');
  });

  test('expiry: stale claim is replaced by a new redeem; worker is idempotent; confirmed claims stay', async () => {
    const q1 = await quote('C6', SHIRT);
    const q2 = await quote('C6', SHIRT);
    const o1 = (await redeem(q1.quoteId)).body.orderId;
    const expireNow = () => r.pool.query("UPDATE promotion_claims SET reserved_until = now() - interval '1 second'; UPDATE customer_promotion_state SET reserved_until = now() - interval '1 second'");
    await expireNow();
    expect((await confirm(o1)).body.error.code).toBe('CLAIM_EXPIRED');

    expect(await r.runtime.services.redemption.expireClaims()).toBe(1);
    expect(await r.runtime.services.redemption.expireClaims()).toBe(0);
    expect(await claims()).toEqual([{ promotion_id: 'ONCE_A', status: 'EXPIRED' }]);
    expect((await r.pool.query('SELECT status FROM orders WHERE id = $1', [o1])).rows[0].status).toBe('EXPIRED');
    expect((await state('ONCE_A')).pending_order_id).toBeNull();

    // New winner, then let its reservation go stale and redeem another quote without the worker.
    const o2 = (await redeem(q2.quoteId)).body.orderId;
    await expireNow();
    const q3 = await quote('C6', SHIRT);
    const res = await redeem(q3.quoteId);
    expect(res.body.requiresCustomerAcceptance).toBe(false);
    expect((await r.pool.query('SELECT status FROM orders WHERE id = $1', [o2])).rows[0].status).toBe('EXPIRED');
    expect((await claims()).map((c) => c.status)).toEqual(['EXPIRED', 'EXPIRED', 'PENDING']);

    await confirm(res.body.orderId);
    await expireNow();
    expect(await r.runtime.services.redemption.expireClaims()).toBe(0);
    expect((await claims())[2].status).toBe('REDEEMED');
  });

  test('idempotency: same key replays, other quote with the key gives 409, 50 parallel give one order', async () => {
    const q1 = await quote('C7', SHIRT);
    const q2 = await quote('C7', SHIRT);
    const a = await redeem(q1.quoteId, 'key-1');
    const b = await redeem(q1.quoteId, 'key-1');
    expect(b.status).toBe(201);
    expect(b.body).toEqual(a.body);
    const c = await redeem(q2.quoteId, 'key-1');
    expect(c.status).toBe(409);
    expect(c.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await r.pool.query('SELECT count(*) AS n FROM orders')).rows[0].n).toBe(1);

    const q3 = await quote('C8', SHIRT);
    const all = await Promise.all(Array.from({ length: 50 }, () => redeem(q3.quoteId, 'par-1')));
    expect(new Set(all.map((x) => x.body.orderId)).size).toBe(1);
    expect(all.every((x) => x.status === 201)).toBe(true);
    expect((await r.pool.query("SELECT count(*) AS n FROM orders WHERE customer_id = 'C8'")).rows[0].n).toBe(1);
    expect((await r.pool.query("SELECT count(*) AS n FROM promotion_claims WHERE customer_id = 'C8'")).rows[0].n).toBe(1);

    const o = a.body.orderId;
    const k1 = await confirm(o, 'conf-1');
    const k2 = await confirm(o, 'conf-1');
    expect(k2.body).toEqual(k1.body);
  });

  test('missing Idempotency-Key returns 400 IDEMPOTENCY_KEY_REQUIRED with no mutation on redeem, confirm, cancel', async () => {
    const q = await quote('C-NOKEY', SHIRT);
    const badRedeem = await redeem(q.quoteId, null);
    expect(badRedeem.status).toBe(400);
    expect(badRedeem.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await r.pool.query("SELECT count(*) AS n FROM orders WHERE customer_id = 'C-NOKEY'")).rows[0].n).toBe(0);

    const o = (await redeem(q.quoteId)).body.orderId;
    const badConfirm = await confirm(o, null);
    expect(badConfirm.status).toBe(400);
    expect(badConfirm.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await r.pool.query('SELECT status FROM orders WHERE id = $1', [o])).rows[0].status).toBe('PENDING');

    const badCancel = await cancel(o, null);
    expect(badCancel.status).toBe(400);
    expect(badCancel.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await r.pool.query('SELECT status FROM orders WHERE id = $1', [o])).rows[0].status).toBe('PENDING');
  });

  test('refund preview reads stored allocations: 333/333/334 order split refunds 666', async () => {
    const q = (await api.post('/api/v1/quotes').send(quoteBody({ customerId: 'C9', cart: cart(['TEE', 1, 1000], ['TEE', 1, 1000], ['TEE', 1, 1000]) }))).body;
    expect(q.discountMinor).toBe(1000);
    const o = (await redeem(q.quoteId)).body.orderId;
    expect((await api.post(`/api/v1/orders/${o}/refund-preview`).send({ unitIds: ['L3#1'] })).status).toBe(409); // not confirmed yet
    await confirm(o);
    const res = await api.post(`/api/v1/orders/${o}/refund-preview`).send({ unitIds: ['L3#1'] });
    expect(res.body).toMatchObject({ refundMinor: 666, units: [{ unitId: 'L3#1', refundMinor: 666 }] });
    const both = await api.post(`/api/v1/orders/${o}/refund-preview`).send({ unitIds: ['L1#1', 'L2#1'] });
    expect(both.body.refundMinor).toBe(667 + 667);
    expect((await api.post(`/api/v1/orders/${o}/refund-preview`).send({ unitIds: ['NOPE#1'] })).status).toBe(404);
  });
});
