// All SQL for orders and order lines. `db` is a pool or a transaction client.
import { isUuid } from './quote.repository.js';

const COLS = `id, quote_id AS "quoteId", customer_id AS "customerId", status, total_minor AS "totalMinor",
  result_json AS result, requires_customer_acceptance AS "requiresCustomerAcceptance", created_at AS "createdAt"`;

export async function findById(db, id, { lock = false } = {}) {
  if (!isUuid(id)) return null;
  const { rows } = await db.query(`SELECT ${COLS} FROM orders WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

export async function findByQuoteId(db, quoteId) {
  const { rows } = await db.query(`SELECT ${COLS} FROM orders WHERE quote_id = $1`, [quoteId]);
  return rows[0] ?? null;
}

export async function insertPending(db, { quoteId, customerId, result, requiresCustomerAcceptance }) {
  const { rows } = await db.query(
    `INSERT INTO orders (quote_id, customer_id, status, total_minor, result_json, requires_customer_acceptance)
     VALUES ($1, $2, 'PENDING', $3, $4, $5) RETURNING id`,
    [quoteId, customerId, result.totalMinor, JSON.stringify(result), requiresCustomerAcceptance],
  );
  return rows[0].id;
}

/** One row per result line; allocations_json holds the per-unit split used for refunds. */
export async function insertLines(db, orderId, lines) {
  if (!lines.length) return;
  await db.query(
    `INSERT INTO order_lines (order_id, source_line_id, product_id, quantity, gross_minor, discount_minor, net_minor, allocations_json)
     SELECT $1, u.id, u.product, u.qty, u.gross, u.disc, u.net, u.alloc::jsonb
     FROM unnest($2::text[], $3::text[], $4::int[], $5::bigint[], $6::bigint[], $7::bigint[], $8::text[]) AS u(id, product, qty, gross, disc, net, alloc)`,
    [orderId, lines.map((l) => l.lineId), lines.map((l) => l.productId), lines.map((l) => l.unitIds.length),
      lines.map((l) => l.grossMinor), lines.map((l) => l.discountMinor), lines.map((l) => l.netMinor),
      lines.map((l) => JSON.stringify(l.units))],
  );
}

export async function listLines(db, orderId) {
  const { rows } = await db.query(
    `SELECT source_line_id AS "lineId", allocations_json AS allocations FROM order_lines WHERE order_id = $1 ORDER BY id`,
    [orderId],
  );
  return rows;
}

export async function setStatus(db, id, status) {
  await db.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
}
