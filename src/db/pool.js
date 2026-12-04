import pg from 'pg';

// pg returns BIGINT as a string. Convert to Number, but only when it is exact.
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new RangeError(`BIGINT ${v} is outside the safe integer range`);
  return n;
});

export function createPool(databaseUrl, { max = 10 } = {}) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max, connectionTimeoutMillis: 5000 });
  // An idle client error must not crash the process.
  pool.on('error', () => {});
  return pool;
}

/** Run fn in one transaction. Always releases the client. */
export async function withTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Keep the original error; the connection is probably broken.
    }
    throw err;
  } finally {
    client.release();
  }
}
