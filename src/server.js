import { loadConfig } from './config/env.js';
import { createPool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { seedIfEmpty } from './db/seed.js';
import { createPricer } from './services/pricing/pricer.js';
import { createRuntime } from './compose.js';
import { createApp } from './app.js';
import { createLogger } from './utils/logger.js';

const config = loadConfig();
const logger = createLogger({ level: config.LOG_LEVEL, base: { replicaId: config.REPLICA_ID } });
const pool = createPool(config.DATABASE_URL, { max: config.PG_POOL_MAX });

await migrate(pool);
await seedIfEmpty(pool);

const pricer = createPricer({ size: config.PRICING_WORKERS });
const { snapshots, services, worker } = createRuntime({ pool, config, logger, pricer });
await snapshots.start();
worker.start();

const app = createApp({ pool, snapshots, services, config });
const server = app.listen(config.PORT, () => logger.info('listening', { port: config.PORT }));

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info('shutting down', { signal });
  // Hard stop if in-flight requests do not finish within the grace period.
  const timer = setTimeout(() => {
    logger.error('grace period exceeded');
    process.exit(1);
  }, config.SHUTDOWN_GRACE_MS);
  timer.unref();
  // Stop accepting new connections, drop idle keep-alive ones, wait for in-flight requests.
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeIdleConnections();
  });
  await worker.stop();
  await pricer.close();
  await snapshots.stop();
  await pool.end();
  logger.info('stopped');
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
