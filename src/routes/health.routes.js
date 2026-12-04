import { Router } from 'express';

export function createHealthRouter({ pool, snapshots, config }) {
  const router = Router();
  router.get('/health', async (_req, res) => {
    const body = { status: 'ok', db: 'up', replicaId: config.REPLICA_ID, snapshot: snapshots.status() };
    try {
      await pool.query('SELECT 1');
    } catch {
      body.status = 'unavailable';
      body.db = 'down';
    }
    res.status(body.db === 'up' ? 200 : 503).json(body);
  });
  return router;
}
