import { z } from 'zod';

// Same ID rule as rules: '#', ':', ',', '|' are separators in unit and candidate IDs.
const id = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, 'Must match ^[A-Za-z0-9_.-]{1,64}$');

/** Build the quote request schema from the configured limits (spec 4.2, plan 1.2). */
export function createQuoteRequestSchema(limits) {
  const line = z.object({
    lineId: id,
    productId: id,
    categoryId: id,
    quantity: z.number().int('Must be an integer').min(1, 'Must be a positive integer').max(limits.MAX_QTY_PER_LINE),
    unitPriceMinor: z.number().int('Must be an integer').min(0).max(limits.MAX_UNIT_PRICE_MINOR),
  }).strict();

  const lines = z.array(line).min(1).max(limits.MAX_LINES).superRefine((ls, ctx) => {
    const seen = new Set();
    ls.forEach((l, i) => {
      if (seen.has(l.lineId)) ctx.addIssue({ code: 'custom', path: [i, 'lineId'], message: 'Duplicate lineId' });
      seen.add(l.lineId);
    });
    if (ls.reduce((n, l) => n + l.quantity, 0) > limits.MAX_UNITS) {
      ctx.addIssue({ code: 'custom', message: `Total units must be at most ${limits.MAX_UNITS}` });
    }
  });

  return z.object({
    customerId: id,
    branchId: id,
    currency: z.string().length(3).optional(),
    cart: z.object({ lines }).strict(),
    customerContext: z.object({
      visitsThisMonth: z.number().int().min(0).max(1000).optional(),
      asOf: z.string().datetime().optional(),
    }).strict().optional(),
  }).strict();
}
