import { jest } from '@jest/globals';
import { z } from 'zod';
import { validateBody } from '../../src/middleware/request-validation.js';
import { createErrorHandler } from '../../src/middleware/error-handler.js';
import { ConflictError } from '../../src/utils/errors.js';

const schema = z.object({ lines: z.array(z.object({ quantity: z.number().int().min(1, 'Must be a positive integer') })) });

describe('request-validation', () => {
  test('invalid body -> ValidationError with exact paths', () => {
    const req = { body: { lines: [{ quantity: 0 }] } };
    const next = jest.fn();
    validateBody(schema)(req, {}, next);
    const err = next.mock.calls[0][0];
    expect(err.status).toBe(400);
    expect(err.details).toEqual([{ path: 'lines[0].quantity', message: 'Must be a positive integer' }]);
  });

  test('valid body is passed on parsed', () => {
    const req = { body: { lines: [{ quantity: 2 }] } };
    const next = jest.fn();
    validateBody(schema)(req, {}, next);
    expect(next).toHaveBeenCalledWith();
  });
});

describe('error-handler', () => {
  const run = (err) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const logger = { error: jest.fn() };
    createErrorHandler(logger)(err, { id: 'r1' }, res, () => {});
    return { res, logger };
  };

  test('app errors keep status and code', () => {
    const { res } = run(new ConflictError('stale', 'STALE'));
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({ error: { code: 'STALE', message: 'stale' } });
  });

  test('unknown errors are hidden behind a 500 and logged', () => {
    const { res, logger } = run(new Error('select * from secrets'));
    expect(res.status).toHaveBeenCalledWith(500);
    expect(JSON.stringify(res.json.mock.calls[0][0])).not.toMatch(/secrets/);
    expect(logger.error).toHaveBeenCalled();
  });

  test('connection errors become 503', () => {
    const e = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    expect(run(e).res.status).toHaveBeenCalledWith(503);
  });
});
