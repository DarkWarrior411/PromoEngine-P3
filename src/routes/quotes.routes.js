import { Router } from 'express';
import { createQuotesController } from '../controllers/quotes.controller.js';
import { validateBody } from '../middleware/request-validation.js';
import { createQuoteRequestSchema } from '../schemas/quote-request.schema.js';

export function createQuotesRouter({ quotes, config }) {
  const c = createQuotesController(quotes);
  const r = Router();
  r.post('/quotes', validateBody(createQuoteRequestSchema(config)), c.create);
  r.get('/quotes/:id', c.get);
  r.get('/quotes/:id/replay', c.replay);
  return r;
}
