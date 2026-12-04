import * as realClaims from '../../src/repositories/claim.repository.js';
import { makeReplica, onceItemPercent, publishRules, quoteBody } from './setup/env.js';

// A real 40P01 is hard to force, so the repository throws it once, as PostgreSQL would.
describe('redeem retries once on deadlock (40P01)', () => {
  let r;
  let failures;
  const deadlock = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });
  beforeAll(async () => {
    const claims = { ...realClaims, stateRows: async (...a) => { if (failures-- > 0) throw deadlock(); return realClaims.stateRows(...a); } };
    r = await makeReplica({ reset: true, repos: { claimRepo: claims } });
    await publishRules(r.api(), [onceItemPercent('ONCE_A', 'SHIRT', 4000)]);
  });
  afterAll(() => r.close());

  const redeem = async (n) => {
    failures = 0; // the quote path also reads state rows
    const q = await r.api().post('/api/v1/quotes').send(quoteBody({ customerId: `DL-${n}-${Math.random()}` }));
    failures = n;
    return r.api().post(`/api/v1/quotes/${q.body.quoteId}/redeem`).set('Idempotency-Key', `dl-${n}-${Math.random()}`);
  };

  test('one deadlock is retried and the order is created', async () => {
    const res = await redeem(1);
    expect(res.status).toBe(201);
    expect(res.body.totalMinor).toBe(2400);
    expect((await r.pool.query('SELECT count(*) AS n FROM orders')).rows[0].n).toBe(1);
  });

  test('a second deadlock is not hidden', async () => {
    expect((await redeem(2)).status).toBe(500);
  });
});
