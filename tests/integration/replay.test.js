import { itemPercent, makeReplica, publishRules, quoteBody } from './setup/env.js';

describe('quote replay', () => {
  let r;
  beforeAll(async () => {
    r = await makeReplica({ reset: true, poolMax: 8 });
  });
  afterAll(() => r.close());

  test('200 quotes on v1 replay identically after v2 is published', async () => {
    const api = r.api();
    await publishRules(api, [itemPercent('V1_SHIRT', 'SHIRT', 4000), itemPercent('V1_CAP', 'CAP', 1000)]);
    const ids = [];
    for (let batch = 0; batch < 10; batch++) {
      const res = await Promise.all(Array.from({ length: 20 }, (_, i) => {
        const n = batch * 20 + i + 1;
        return api.post('/api/v1/quotes').send(quoteBody({ cart: { lines: [
          { lineId: 'L1', productId: 'SHIRT', categoryId: 'A', quantity: (n % 4) + 1, unitPriceMinor: 1000 + n },
          { lineId: 'L2', productId: 'CAP', categoryId: 'A', quantity: (n % 3) + 1, unitPriceMinor: 300 + n },
        ] } }));
      }));
      res.forEach((x) => { expect(x.status).toBe(201); ids.push(x.body.quoteId); });
    }
    const v2 = await publishRules(api, [itemPercent('V2_SHIRT', 'SHIRT', 9000)]);
    expect(v2.version).toBe(2);

    for (const id of ids) {
      const rep = await api.get(`/api/v1/quotes/${id}/replay`);
      expect(rep.status).toBe(200);
      expect(rep.body).toMatchObject({ matchesOriginal: true, ruleSetVersion: 1 });
      expect(rep.body.trace.applied.every((a) => a.rule.startsWith('V1_'))).toBe(true);
    }
    // Replay does not write.
    expect((await r.pool.query('SELECT count(*) AS n FROM quotes')).rows[0].n).toBe(200);
  }, 60000);

  test('replay of an unknown quote is 404', async () => {
    expect((await r.api().get('/api/v1/quotes/00000000-0000-4000-8000-000000000000/replay')).status).toBe(404);
    expect((await r.api().get('/api/v1/quotes/bad/replay')).status).toBe(404);
  });

  test('a changed stored result is reported as matchesOriginal false', async () => {
    const q = await r.api().post('/api/v1/quotes').send(quoteBody());
    await r.pool.query("UPDATE quotes SET result_json = jsonb_set(result_json, '{totalMinor}', '1') WHERE id = $1", [q.body.quoteId]);
    expect((await r.api().get(`/api/v1/quotes/${q.body.quoteId}/replay`)).body.matchesOriginal).toBe(false);
  });
});
