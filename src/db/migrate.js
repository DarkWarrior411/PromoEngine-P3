import fs from 'node:fs/promises';
import { sha256Hex } from '../utils/canonical-json.js';

export const MIGRATE_LOCK_ID = 727001;
const DEFAULT_DIR = new URL('./migrations/', import.meta.url);

/** Apply new migrations in name order. Returns the names applied by this call. */
export async function migrate(pool, { dir = DEFAULT_DIR } = {}) {
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const client = await pool.connect();
  const applied = [];
  try {
    // Two replicas may start together; the lock makes the second one wait.
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATE_LOCK_ID]);
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await client.query('SELECT name, checksum FROM schema_migrations');
    const done = new Map(rows.map((r) => [r.name, r.checksum]));
    for (const name of files) {
      const sql = await fs.readFile(new URL(name, dir), 'utf8');
      const checksum = sha256Hex(sql);
      if (done.has(name)) {
        if (done.get(name) !== checksum) throw new Error(`Schema drift: migration ${name} changed after it was applied`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      applied.push(name);
    }
    return applied;
  } finally {
    // Unlock explicitly; a pooled connection keeps session locks alive.
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATE_LOCK_ID]).catch(() => {});
    client.release();
  }
}
