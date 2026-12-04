import pg from 'pg';
import * as realRepo from '../../src/repositories/rule-set.repository.js';
import { createPool } from '../../src/db/pool.js';
import { createSnapshotProvider } from '../../src/services/rules/snapshot-provider.js';
import { itemPercent, makeReplica, publishRules, waitFor } from './setup/env.js';
import { testDatabaseUrl } from './setup/test-db.js';

const A = '/api/v1/admin/rule-sets';
const active = async (pool) => (await pool.query("SELECT value FROM system_config WHERE key = 'active_rule_set'")).rows[0].value;

describe('rule versioning and publication', () => {
  let r;
  beforeEach(async () => {
    r = await makeReplica({ reset: true });
  });
  afterEach(() => r.close());

  test('draft, put, validate, publish; versions increment; published set is immutable', async () => {
    const api = r.api();
    const d = await api.post(A).send({ name: 'one' });
    expect(d.status).toBe(201);
    expect(d.body).toMatchObject({ status: 'DRAFT', version: null });
    expect((await api.put(`${A}/${d.body.id}/rules`).send({ rules: [itemPercent('R1', 'SHIRT', 1000)] })).status).toBe(200);
    expect((await api.post(`${A}/${d.body.id}/validate`)).body).toMatchObject({ valid: true, ruleCount: 1 });
    const p1 = await api.post(`${A}/${d.body.id}/publish`).set('Idempotency-Key', 'rv-p1');
    expect(p1.status).toBe(200);
    expect(p1.body).toMatchObject({ version: 1, status: 'PUBLISHED' });
    expect(r.runtime.snapshots.current().version).toBe(1); // publisher swapped before returning

    const put = await api.put(`${A}/${d.body.id}/rules`).send({ rules: [] });
    expect(put.status).toBe(409);
    expect(put.body.error.code).toBe('RULE_SET_NOT_DRAFT');
    expect((await api.post(`${A}/${d.body.id}/publish`).set('Idempotency-Key', 'rv-p1-again')).status).toBe(409);

    expect((await publishRules(api, [itemPercent('R2', 'CAP', 500)])).version).toBe(2);
    expect(r.runtime.snapshots.current().version).toBe(2);
  });

  test('unknown or malformed ids give 404; invalid PUT gives 422 and stores nothing', async () => {
    const api = r.api();
    expect((await api.post(`${A}/not-a-uuid/publish`).set('Idempotency-Key', 'rv-404')).status).toBe(404);
    const d = await api.post(A).send({ name: 'x' });
    const bad = await api.put(`${A}/${d.body.id}/rules`).send({ rules: [itemPercent('R1', 'SHIRT', 99999)] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.details[0].path).toBe('rules[0].effect.basisPoints');
    expect((await r.pool.query('SELECT count(*) AS n FROM promotion_rules')).rows[0].n).toBe(0);
  });

  test('invalid stored draft: validate reports, publish gives 422, pointer unchanged', async () => {
    const api = r.api();
    await publishRules(api, [itemPercent('R1', 'SHIRT', 1000)]);
    const before = await active(r.pool);
    const d = await api.post(A).send({ name: 'bad' });
    // Bypass the API to plant an invalid rule.
    await r.pool.query(
      "INSERT INTO promotion_rules (rule_set_id, rule_id, type, priority, rule_json) VALUES ($1, 'X', 'ITEM_PERCENT', 1, '{\"id\":\"X\"}')", [d.body.id],
    );
    expect((await api.post(`${A}/${d.body.id}/validate`)).body.valid).toBe(false);
    const pub = await api.post(`${A}/${d.body.id}/publish`).set('Idempotency-Key', 'rv-422');
    expect(pub.status).toBe(422);
    expect(pub.body.error.code).toBe('RULE_SET_INVALID');
    expect(await active(r.pool)).toBe(before);
    expect((await r.pool.query('SELECT status FROM rule_sets WHERE id = $1', [d.body.id])).rows[0].status).toBe('DRAFT');
  });

  test('rollback sends no NOTIFY and leaves the pointer', async () => {
    const api = r.api();
    await publishRules(api, [itemPercent('R1', 'SHIRT', 1000)]);
    const before = await active(r.pool);
    await r.close();
    const notes = [];
    const listener = new pg.Client({ connectionString: testDatabaseUrl() });
    await listener.connect();
    await listener.query('LISTEN rule_set_published');
    listener.on('notification', (n) => notes.push(n));
    // Fail after the pointer was updated and the NOTIFY was queued.
    const failing = { ...realRepo, notifyPublished: async (db, id) => { await realRepo.notifyPublished(db, id); throw new Error('boom'); } };
    r = await makeReplica({ repos: { ruleSetRepo: failing } });
    const d = await r.api().post(A).send({ name: 'x' });
    await r.api().put(`${A}/${d.body.id}/rules`).send({ rules: [itemPercent('R2', 'CAP', 500)] });
    const pub = await r.api().post(`${A}/${d.body.id}/publish`).set('Idempotency-Key', 'rv-500');
    expect(pub.status).toBe(500);
    await new Promise((res) => setTimeout(res, 300));
    expect(notes).toHaveLength(0);
    expect(await active(r.pool)).toBe(before);
    expect((await r.pool.query('SELECT status, version FROM rule_sets WHERE id = $1', [d.body.id])).rows[0]).toEqual({ status: 'DRAFT', version: null });
    await listener.end();
  });

  test('two providers converge through NOTIFY within 2 s (poll is slow)', async () => {
    const pool2 = createPool(testDatabaseUrl(), { max: 2 });
    const second = createSnapshotProvider({ pool: pool2, databaseUrl: testDatabaseUrl(), pollMs: 60000, ruleSetRepo: realRepo, replicaId: 'two' });
    await second.start();
    await publishRules(r.api(), [itemPercent('R1', 'SHIRT', 1000)]);
    await waitFor(() => second.current()?.version === 1, 2000);
    await publishRules(r.api(), [itemPercent('R2', 'SHIRT', 2000)]);
    await waitFor(() => second.current()?.version === 2, 2000);
    await second.stop();
    await pool2.end();
  });

  test('with LISTEN disabled the poll alone converges', async () => {
    const pool2 = createPool(testDatabaseUrl(), { max: 2 });
    const second = createSnapshotProvider({ pool: pool2, databaseUrl: testDatabaseUrl(), pollMs: 100, ruleSetRepo: realRepo, listen: false });
    await second.start();
    await publishRules(r.api(), [itemPercent('R1', 'SHIRT', 1000)]);
    await waitFor(() => second.current()?.version === 1, 2000);
    await second.stop();
    await pool2.end();
  });

  test('a corrupt hash keeps the old snapshot and sets lastError', async () => {
    await publishRules(r.api(), [itemPercent('R1', 'SHIRT', 1000)]);
    const { rows } = await r.pool.query(
      "INSERT INTO rule_sets (name, version, status, content_hash, published_at) VALUES ('evil', 2, 'PUBLISHED', 'deadbeef', now()) RETURNING id",
    );
    await r.pool.query("INSERT INTO promotion_rules (rule_set_id, rule_id, type, priority, rule_json) VALUES ($1, 'R9', 'ITEM_PERCENT', 1, $2)", [rows[0].id, JSON.stringify(itemPercent('R9', 'CAP', 100))]);
    await r.pool.query("UPDATE system_config SET value = $1 WHERE key = 'active_rule_set'", [rows[0].id]);
    await r.runtime.snapshots.refresh();
    expect(r.runtime.snapshots.current().version).toBe(1);
    expect(r.runtime.snapshots.status().lastError).toMatch(/hash/i);
    const health = await r.api().get('/api/v1/health');
    expect(health.body.snapshot).toMatchObject({ version: 1, replicaId: 'test' });
  });

  test('publish idempotency: same key replays, other body gives 409, no second version', async () => {
    const api = r.api();
    const d1 = await api.post(A).send({ name: 'a' });
    const d2 = await api.post(A).send({ name: 'b' });
    await api.put(`${A}/${d1.body.id}/rules`).send({ rules: [itemPercent('R1', 'SHIRT', 1000)] });
    await api.put(`${A}/${d2.body.id}/rules`).send({ rules: [itemPercent('R2', 'SHIRT', 1000)] });
    const first = await api.post(`${A}/${d1.body.id}/publish`).set('Idempotency-Key', 'k1');
    const again = await api.post(`${A}/${d1.body.id}/publish`).set('Idempotency-Key', 'k1');
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    const other = await api.post(`${A}/${d2.body.id}/publish`).set('Idempotency-Key', 'k1');
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await r.pool.query('SELECT count(*) AS n FROM rule_sets WHERE version IS NOT NULL')).rows[0].n).toBe(1);
  });

  test('publish without Idempotency-Key returns 400 IDEMPOTENCY_KEY_REQUIRED and leaves draft unpublished', async () => {
    const api = r.api();
    const d = await api.post(A).send({ name: 'no-key' });
    await api.put(`${A}/${d.body.id}/rules`).send({ rules: [itemPercent('R1', 'SHIRT', 1000)] });
    const res = await api.post(`${A}/${d.body.id}/publish`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await r.pool.query('SELECT status, version FROM rule_sets WHERE id = $1', [d.body.id])).rows[0]).toEqual({ status: 'DRAFT', version: null });
  });
});
