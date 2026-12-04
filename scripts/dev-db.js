// Persistent local PostgreSQL for development (no Docker). Data lives in data/pg.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

const port = Number(process.env.DEV_PG_PORT ?? 25330);
const password = process.env.DEV_PG_PASSWORD;
if (!password) throw new Error('DEV_PG_PASSWORD must be set');

const databaseDir = fileURLToPath(new URL('../data/pg', import.meta.url));
const fresh = !fs.existsSync(`${databaseDir}/PG_VERSION`);

const pg = new EmbeddedPostgres({ databaseDir, port, user: 'postgres', password, persistent: true, onLog: () => {} });
if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase('promo');

console.log(`DATABASE_URL=postgres://postgres:${encodeURIComponent(password)}@localhost:${port}/promo`);
console.log('Press Ctrl+C to stop.');

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
