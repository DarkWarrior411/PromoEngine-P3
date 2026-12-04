import { ValidationError } from '../utils/errors.js';

/** Zod issues -> the details array of the error shape (spec 10.4). */
export function zodDetails(zodError) {
  return zodError.issues.map((i) => ({
    path: i.path.reduce((s, p) => (typeof p === 'number' ? `${s}[${p}]` : s ? `${s}.${p}` : String(p)), ''),
    message: i.message,
  }));
}

/** Parse req.body with a Zod schema. Replaces req.body with the parsed value. */
export function validateBody(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return next(new ValidationError('Request validation failed', zodDetails(parsed.error)));
    req.body = parsed.data;
    return next();
  };
}
