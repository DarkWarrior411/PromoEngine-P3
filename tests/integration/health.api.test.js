import request from 'supertest';
import { createApp } from '../../src/app.js';
import { createPool } from '../../src/db/pool.js';
import { loadConfig } from '../../src/config/env.js';
import { testDatabaseUrl } from './setup/test-db.js';

const snapshots = { status: () => ({ replicaId: 'test', version: null, lastRefreshAt: null, lastError: null }) };
const cfg = (extra = {}) => loadConfig({ DATABASE_URL: testDatabaseUrl(), LOG_LEVEL: 'silent', REPLICA_ID: 'test', ...extra });

describe('health and HTTP skeleton', () => {
  let pool;
  beforeAll(() => {
    pool = createPool(testDatabaseUrl(), { max: 2 });
  });
  afterAll(() => pool.end());

  test('200 when the database is up', async () => {
    const res = await request(createApp({ pool, snapshots, config: cfg() })).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'ok', db: 'up', replicaId: 'test', snapshot: { replicaId: 'test' } });
  });

  test('503 when the pool points to a dead port', async () => {
    const dead = createPool('postgres://postgres:password@127.0.0.1:1/none', { max: 1 });
    const res = await request(createApp({ pool: dead, snapshots, config: cfg() })).get('/api/v1/health');
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ status: 'unavailable', db: 'down' });
    await dead.end();
  });

  test('malformed JSON gives 400 in the error shape', async () => {
    const res = await request(createApp({ pool, snapshots, config: cfg() }))
      .post('/api/v1/quotes').set('content-type', 'application/json').send('{"a":');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { code: 'MALFORMED_JSON', message: expect.any(String) } });
  });

  test('body over the limit gives 413 in the error shape', async () => {
    const res = await request(createApp({ pool, snapshots, config: cfg({ BODY_LIMIT: '1kb' }) }))
      .post('/api/v1/quotes').send({ pad: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  test('unknown route gives 404 in the error shape; request id is returned', async () => {
    const res = await request(createApp({ pool, snapshots, config: cfg() })).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('ROUTE_NOT_FOUND');
    expect(res.headers['x-request-id']).toBeTruthy();
  });
});
