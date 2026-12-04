// Builds a full app (pool, runtime, express) against the test database.
import request from 'supertest';
import { createApp } from '../../../src/app.js';
import { createRuntime } from '../../../src/compose.js';
import { loadConfig } from '../../../src/config/env.js';
import { createPool } from '../../../src/db/pool.js';
import { resetDb, testDatabaseUrl } from './test-db.js';

export function makeConfig(extra = {}) {
  return loadConfig({ DATABASE_URL: testDatabaseUrl(), LOG_LEVEL: process.env.DBG ? 'error' : 'silent', REPLICA_ID: 'test', POLL_MS: '200', ...extra });
}

/** One replica: own pool, snapshot provider, app. Call close() when done. */
export async function makeReplica({ listen = true, repos, config: extra, poolMax = 5, wrapPool, reset = false } = {}) {
  const config = makeConfig(extra);
  const pool = createPool(config.DATABASE_URL, { max: poolMax });
  // Reset before the provider starts: a reset reuses version numbers, which a running provider would skip.
  if (reset) await resetDb(pool);
  const dbPool = wrapPool ? wrapPool(pool) : pool;
  const runtime = createRuntime({ pool: dbPool, config, listen, repos });
  await runtime.snapshots.start();
  const app = createApp({ pool: dbPool, snapshots: runtime.snapshots, services: runtime.services, config });
  return {
    app, pool, config, runtime, api: () => request(app),
    close: async () => { await runtime.worker.stop(); await runtime.snapshots.stop(); await pool.end(); },
  };
}

// Rule builders (raw rule JSON as the admin API receives it).
export const itemPercent = (id, product, bp, extra = {}) => ({
  id, name: id, type: 'ITEM_PERCENT', priority: 10, active: true, stackable: false,
  conditions: { productIds: [product] }, effect: { basisPoints: bp }, ...extra,
});
export const onceItemPercent = (id, product, bp, extra = {}) => ({
  id, name: id, type: 'ONCE_PER_30_DAYS', effectType: 'ITEM_PERCENT', priority: 10, active: true, stackable: false,
  conditions: { productIds: [product], customerLimit: { periodDays: 30 } }, effect: { basisPoints: bp }, ...extra,
});

let pubSeq = 0;

/** Create a draft, put rules, publish. Returns the publish body. */
export async function publishRules(api, rules, name = 'test') {
  const draft = await api.post('/api/v1/admin/rule-sets').send({ name });
  const put = await api.put(`/api/v1/admin/rule-sets/${draft.body.id}/rules`).send({ rules });
  if (put.status !== 200) throw new Error(`PUT rules failed: ${JSON.stringify(put.body)}`);
  const pub = await api.post(`/api/v1/admin/rule-sets/${draft.body.id}/publish`).set('Idempotency-Key', `pub-${++pubSeq}`);
  if (pub.status !== 200) throw new Error(`publish failed: ${JSON.stringify(pub.body)}`);
  return pub.body;
}

export const quoteBody = (extra = {}) => ({
  customerId: 'CUST-1', branchId: 'B1',
  cart: { lines: [{ lineId: 'L1', productId: 'SHIRT', categoryId: 'APPAREL', quantity: 2, unitPriceMinor: 2000 }] },
  ...extra,
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function waitFor(fn, timeoutMs = 3000, stepMs = 25) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(stepMs);
  }
}
