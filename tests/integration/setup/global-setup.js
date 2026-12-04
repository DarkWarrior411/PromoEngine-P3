import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { createPool } from '../../../src/db/pool.js';
import { migrate } from '../../../src/db/migrate.js';

const DB_NAME = 'promo_test';

// Use TEST_DATABASE_URL when given (Docker/CI); its database name must end in `_test`.
// Never read DATABASE_URL: the tests truncate tables. Otherwise start a throwaway embedded PostgreSQL.
export default async function globalSetup() {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (testUrl) {
    const name = decodeURIComponent(new URL(testUrl).pathname.slice(1));
    if (!name.endsWith('_test')) throw new Error(`TEST_DATABASE_URL database "${name}" must end in _test; tests wipe it`);
    process.env.DATABASE_URL = testUrl;
  } else {
    const port = Number(process.env.TEST_PG_PORT ?? 25329);
    const databaseDir = fileURLToPath(new URL('../../../temp/pg-test', import.meta.url));
    // A killed earlier run leaves files behind (for example postmaster.pid); start clean.
    fs.rmSync(databaseDir, { recursive: true, force: true });
    const pgInstance = new EmbeddedPostgres({
      databaseDir, port, user: 'postgres', password: 'password', persistent: false, onLog: () => {}, onError: () => {},
    });
    await pgInstance.initialise();
    await pgInstance.start();
    await pgInstance.createDatabase(DB_NAME);
    globalThis.__EMBEDDED_PG__ = pgInstance;
    process.env.DATABASE_URL = `postgres://postgres:password@localhost:${port}/${DB_NAME}`;
    process.env.TEST_PG_EMBEDDED = '1';
  }
  const pool = createPool(process.env.DATABASE_URL, { max: 2 });
  try {
    await migrate(pool);
  } finally {
    await pool.end();
  }
}
