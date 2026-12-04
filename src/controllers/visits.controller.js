import { idempotencyKey } from '../middleware/idempotency.js';

export function createVisitsController(service) {
  return {
    record: async (req, res) => {
      const out = await service.recordVisit(idempotencyKey(req), req.body);
      res.status(out.status).json(out.body);
    },
  };
}
