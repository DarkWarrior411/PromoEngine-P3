import { AppError, DependencyError, NotFoundError } from '../utils/errors.js';

// Node socket errors and PostgreSQL classes 08 (connection) / 57P (shutdown) mean the DB is unavailable.
const isDbDown = (e) => ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(e.code)
  || /^(08|57P)/.test(e.code ?? '') || /timeout exceeded when trying to connect|Connection terminated/i.test(e.message ?? '');

export function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`, 'ROUTE_NOT_FOUND'));
}

export function createErrorHandler(logger) {
  // Express needs the 4-argument signature to treat this as an error handler.
  return (err, req, res, _next) => {
    let appErr = err;
    if (err.type === 'entity.parse.failed') {
      appErr = new AppError(400, 'MALFORMED_JSON', 'Request body is not valid JSON');
    } else if (err.type === 'entity.too.large') {
      appErr = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    } else if (!(err instanceof AppError)) {
      appErr = isDbDown(err) ? new DependencyError('Database is unavailable', 'DATABASE_UNAVAILABLE')
        : new AppError(500, 'INTERNAL_ERROR', 'Unexpected server error');
      // Log the real cause; never send it to the client.
      logger.error('unhandled error', { requestId: req.id, error: err.message, stack: err.stack });
    }
    const error = { code: appErr.code, message: appErr.message };
    if (appErr.details?.length) error.details = appErr.details;
    res.status(appErr.status).json({ error });
  };
}
