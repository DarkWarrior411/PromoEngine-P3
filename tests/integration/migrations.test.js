import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { seedIfEmpty } from '../../src/db/seed.js';
import { createScratchDb, resetDb, testDatabaseUrl } from './setup/test-db.js';

const TABLES = [
  'rule_sets', 'promotion_rules', 'system_config', 'quotes', 'orders', 'order_lines',
  'promotion_claims', 'customer_promotion_state', 'visits', 'idempotency_keys', 'schema_migrations',
];

describe('migrations', () => {
  let scratch;
  let pool;

  beforeEach(async () => {
    scratch = await createScratchDb('promo_mig_test');
    pool = createPool(scratch.url, { max: 4 });
  });
  afterEach(async () => {
    await pool.end();
    await scratch.drop();
  });

  test('empty database gets every table; second run is a no-op', async () => {
    expect(await migrate(pool)).toEqual(['001_init.sql']);
    const { rows } = await pool.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'");
    const names = rows.map((r) => r.table_name);
    for (const t of TABLES) expect(names).toContain(t);
    expect(await migrate(pool)).toEqual([]);
  });

  test('changed checksum of an applied file throws', async () => {
    await migrate(pool);
    await pool.query("UPDATE schema_migrations SET checksum = 'tampered'");
    await expect(migrate(pool)).rejects.toThrow(/Schema drift/);
  });

  test('failed migration rolls back and is not recorded', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
    fs.writeFileSync(path.join(dir, '001_bad.sql'), 'CREATE TABLE t1 (id int); SELECT 1/0;');
    await expect(migrate(pool, { dir: new URL(`file:///${dir.replace(/\\/g, '/')}/`) })).rejects.toThrow(/division by zero/);
    const { rows } = await pool.query("SELECT to_regclass('t1') AS t, (SELECT count(*) FROM schema_migrations) AS n");
    expect(rows[0].t).toBeNull();
    expect(rows[0].n).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('parallel migrate() calls both succeed', async () => {
    const results = await Promise.all([migrate(pool), migrate(pool), migrate(pool)]);
    expect(results.flat()).toEqual(['001_init.sql']);
  });

  test('bigint comes back as a Number; unsafe values throw', async () => {
    expect((await pool.query('SELECT 5::bigint AS v')).rows[0].v).toBe(5);
    await expect(pool.query('SELECT 9007199254740993::bigint AS v')).rejects.toThrow(RangeError);
  });

  test('partial unique index allows one PENDING claim per customer and promotion', async () => {
    await migrate(pool);
    await pool.query("INSERT INTO rule_sets (name, version, status) VALUES ('s', 1, 'DRAFT')");
    await pool.query("INSERT INTO quotes (customer_id, branch_id, rule_set_id, rule_version, content_hash, cart_snapshot, result_json, total_minor) SELECT 'C', 'B', id, 1, 'h', '{}', '{}', 0 FROM rule_sets");
    await pool.query("INSERT INTO orders (quote_id, customer_id, status, total_minor, result_json) SELECT id, 'C', 'PENDING', 0, '{}' FROM quotes");
    const claim = (status) => pool.query(
      "INSERT INTO promotion_claims (customer_id, promotion_id, order_id, status) SELECT 'C', 'P', id, $1 FROM orders", [status],
    );
    await claim('PENDING');
    await expect(claim('PENDING')).rejects.toThrow(/promotion_claims_one_pending_idx/);
    await claim('EXPIRED');
  });
});

describe('seed on the shared test database', () => {
  test('seeds once, publishes version 1, then does nothing', async () => {
    const pool = createPool(testDatabaseUrl(), { max: 4 });
    await resetDb(pool);
    const results = await Promise.all([seedIfEmpty(pool), seedIfEmpty(pool)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const { rows } = await pool.query(
      "SELECT s.version, s.status, s.content_hash, (SELECT count(*) FROM promotion_rules) AS n FROM rule_sets s JOIN system_config c ON c.value = s.id::text WHERE c.key = 'active_rule_set'",
    );
    expect(rows[0]).toMatchObject({ version: 1, status: 'PUBLISHED', n: 4 });
    expect(rows[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await seedIfEmpty(pool)).toBe(false);
    await resetDb(pool);
    await pool.end();
  });
});
