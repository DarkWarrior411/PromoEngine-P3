import { Router } from 'express';
import { z } from 'zod';
import { createOrdersController } from '../controllers/orders.controller.js';
import { validateBody } from '../middleware/request-validation.js';

const refundBody = z.object({ unitIds: z.array(z.string().min(1).max(140)).min(1).max(1000) }).strict();

export function createOrdersRouter(service) {
  const c = createOrdersController(service);
  const r = Router();
  r.post('/quotes/:id/redeem', c.redeem);
  r.post('/orders/:id/confirm', c.confirm);
  r.post('/orders/:id/cancel', c.cancel);
  r.post('/orders/:id/refund-preview', validateBody(refundBody), c.refundPreview);
  return r;
}
