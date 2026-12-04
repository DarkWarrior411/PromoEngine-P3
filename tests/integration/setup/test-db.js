import { createPool } from '../../../src/db/pool.js';

const TABLES = [
  'idempotency_keys', 'visits', 'customer_promotion_state', 'promotion_claims', 'order_lines',
  'orders', 'quotes', 'promotion_rules', 'rule_sets',
];

export const testDatabaseUrl = () => process.env.DATABASE_URL;

/** Empty all data tables and reset the active-rule-set pointer. */
export async function resetDb(pool) {
  await pool.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
  await pool.query("UPDATE system_config SET value = NULL WHERE key = 'active_rule_set'");
}

/** Create an empty scratch database next to the test one. Returns its URL and a drop function. */
export async function createScratchDb(name) {
  const url = new URL(testDatabaseUrl());
  const admin = createPool(Object.assign(new URL(url), { pathname: '/postgres' }).toString(), { max: 1 });
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    drop: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}
