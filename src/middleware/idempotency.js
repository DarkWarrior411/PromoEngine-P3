// Small idempotency helper (spec 10.5, plan 2.9 step 1). Not a framework.
import { withTransaction } from '../db/pool.js';
import { canonicalize, sha256Hex } from '../utils/canonical-json.js';
import { ConflictError, ValidationError } from '../utils/errors.js';

export const hashRequest = (value) => sha256Hex(canonicalize(value));

/** Read the Idempotency-Key header (required by default for mutating endpoints). */
export function idempotencyKey(req, { required = true } = {}) {
  const raw = req.get('idempotency-key');
  if (raw === undefined) {
    if (required) throw new ValidationError('Idempotency-Key header is required', [], 'IDEMPOTENCY_KEY_REQUIRED');
    return null;
  }
  const key = raw.trim();
  if (key.length < 1 || key.length > 200) {
    throw new ValidationError(
      key.length === 0 ? 'Idempotency-Key header is required' : 'Idempotency-Key must be 1-200 characters',
      [],
      key.length === 0 && required ? 'IDEMPOTENCY_KEY_REQUIRED' : 'VALIDATION_ERROR',
    );
  }
  return key;
}

/**
 * Run work(client) in one transaction. work returns { status, body }.
 * With a key, the key row and the stored response commit with the work, so a rollback removes the key.
 * A concurrent request with the same key waits on the key row, then gets the stored response.
 */
export async function runIdempotent(pool, { scope, key, requestHash, work }) {
  if (!key) return withTransaction(pool, work);
  return withTransaction(pool, async (client) => {
    for (let attempt = 0; attempt < 5; attempt++) {
      const ins = await client.query(
        'INSERT INTO idempotency_keys (scope, key, request_hash) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING key',
        [scope, key, requestHash],
      );
      if (ins.rowCount === 1) {
        const out = await work(client);
        await client.query('UPDATE idempotency_keys SET status_code = $3, response_json = $4 WHERE scope = $1 AND key = $2', [scope, key, out.status, JSON.stringify(out.body)]);
        return out;
      }
      const { rows } = await client.query('SELECT request_hash, status_code, response_json FROM idempotency_keys WHERE scope = $1 AND key = $2', [scope, key]);
      if (!rows.length) continue; // the first request rolled back; try to claim the key again
      if (rows[0].request_hash !== requestHash) throw new ConflictError('Idempotency key was used with a different request', 'IDEMPOTENCY_KEY_REUSED');
      return { status: rows[0].status_code, body: rows[0].response_json };
    }
    throw new ConflictError('Idempotency key is busy', 'IDEMPOTENCY_KEY_BUSY');
  });
}
