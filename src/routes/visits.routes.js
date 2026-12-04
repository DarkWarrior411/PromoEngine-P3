import { Router } from 'express';
import { z } from 'zod';
import { createVisitsController } from '../controllers/visits.controller.js';
import { validateBody } from '../middleware/request-validation.js';

const id = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'Must match ^[A-Za-z0-9_.-]{1,64}$');
const visitBody = z.object({
  customerId: id,
  branchId: id,
  visitedAt: z.string().datetime().optional(),
}).strict();

export function createVisitsRouter(service) {
  const c = createVisitsController(service);
  const r = Router();
  r.post('/visits', validateBody(visitBody), c.record);
  return r;
}
