import { randomUUID } from 'node:crypto';
import express from 'express';
import { createHealthRouter } from './routes/health.routes.js';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler.js';
import { createRulesRouter } from './routes/rules.routes.js';
import { createQuotesRouter } from './routes/quotes.routes.js';
import { createOrdersRouter } from './routes/orders.routes.js';
import { createVisitsRouter } from './routes/visits.routes.js';
import { createLogger } from './utils/logger.js';

/** Build the Express app. Tests call this directly; server.js adds listen and shutdown. */
export function createApp({ pool, snapshots, services = {}, config }) {
  const logger = createLogger({ level: config.LOG_LEVEL, base: { replicaId: config.REPLICA_ID } });
  const app = express();
  app.disable('x-powered-by');
  app.locals.services = services;

  app.use((req, res, next) => {
    req.id = req.get('x-request-id') ?? randomUUID();
    res.set('x-request-id', req.id);
    const start = process.hrtime.bigint();
    res.on('finish', () => logger.info('request', {
      requestId: req.id, method: req.method, path: req.path, status: res.statusCode,
      durationMs: Number(process.hrtime.bigint() - start) / 1e6,
    }));
    next();
  });
  // Rule sets can be large: admin routes get a bigger limit (body-parser skips an already parsed body).
  app.use('/api/v1/admin', express.json({ limit: config.ADMIN_BODY_LIMIT }));
  app.use(express.json({ limit: config.BODY_LIMIT }));

  app.use('/api/v1', createHealthRouter({ pool, snapshots, config }));
  if (services.ruleSets) app.use('/api/v1', createRulesRouter(services.ruleSets));
  if (services.quotes) app.use('/api/v1', createQuotesRouter({ quotes: services.quotes, config }));
  if (services.redemption) app.use('/api/v1', createOrdersRouter(services.redemption));
  if (services.visits) app.use('/api/v1', createVisitsRouter(services.visits));

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return app;
}
