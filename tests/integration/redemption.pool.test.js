import { makeReplica, onceItemPercent, publishRules, quoteBody } from './setup/env.js';

// A pool of 1 and a cold cache: a second connection inside the transaction would hang until timeout.
describe('redeem with a cold snapshot cache and a one-connection pool', () => {
  let a;
  let b;
  afterAll(async () => { await a?.close(); await b?.close(); });

  test('loads the quote rule set on the transaction client', async () => {
    a = await makeReplica({ reset: true });
    await publishRules(a.api(), [onceItemPercent('ONCE_A', 'SHIRT', 4000)]);
    const q = await a.api().post('/api/v1/quotes').send(quoteBody());
    await publishRules(a.api(), [onceItemPercent('ONCE_A', 'SHIRT', 1000)], 'v2');
    b = await makeReplica({ poolMax: 1 }); // starts on v2; v1 is not cached
    const res = await b.api().post(`/api/v1/quotes/${q.body.quoteId}/redeem`).set('Idempotency-Key', 'pool-1');
    expect(res.status).toBe(201);
    expect(res.body.totalMinor).toBe(2400);
  }, 15000);
});
