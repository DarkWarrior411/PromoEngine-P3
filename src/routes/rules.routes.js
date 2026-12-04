import { Router } from 'express';
import { z } from 'zod';
import { createRulesController } from '../controllers/rules.controller.js';
import { validateBody } from '../middleware/request-validation.js';

const createBody = z.object({ name: z.string().min(1).max(200) }).strict();
const rulesBody = z.object({ rules: z.array(z.unknown()) }).strict();

// Assessment-only admin routes: no authentication. Do not expose them publicly.
export function createRulesRouter(service) {
  const c = createRulesController(service);
  const r = Router();
  r.post('/admin/rule-sets', validateBody(createBody), c.create);
  r.put('/admin/rule-sets/:id/rules', validateBody(rulesBody), c.putRules);
  r.post('/admin/rule-sets/:id/validate', c.validate);
  r.post('/admin/rule-sets/:id/publish', c.publish);
  return r;
}
