// SQL for customer promotion state and claims. Time checks use the DB clock (replica clocks differ).
// Lock order everywhere: state rows (sorted by customer, promotion) before claim rows.

/** Create missing state rows. */
export async function ensureState(db, customerId, promotionIds) {
  if (!promotionIds.length) return;
  await db.query(
    'INSERT INTO customer_promotion_state (customer_id, promotion_id) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING',
    [customerId, promotionIds],
  );
}

/** State rows with an `unavailable` flag: redeemed in the last 30 days or held by an unexpired reservation. */
export async function stateRows(db, customerId, promotionIds, { lock = false } = {}) {
  if (!promotionIds.length) return [];
  const { rows } = await db.query(
    `SELECT promotion_id AS "promotionId",
            (COALESCE(last_redeemed_at > now() - interval '30 days', false)
             OR (pending_order_id IS NOT NULL AND reserved_until > now())) AS unavailable
     FROM customer_promotion_state WHERE customer_id = $1 AND promotion_id = ANY($2::text[])
     ORDER BY promotion_id${lock ? ' FOR UPDATE' : ''}`,
    [customerId, promotionIds],
  );
  return rows;
}

/** Quote path: restricted rule IDs the customer cannot use now (read only). */
export async function findUnavailable(db, customerId, promotionIds) {
  return (await stateRows(db, customerId, promotionIds)).filter((r) => r.unavailable).map((r) => r.promotionId);
}

/** Stale reservations must be EXPIRED before a new PENDING claim (partial unique index). */
export async function expireStale(db, customerId, promotionIds) {
  const { rows } = await db.query(
    `UPDATE promotion_claims SET status = 'EXPIRED'
     WHERE customer_id = $1 AND promotion_id = ANY($2::text[]) AND status = 'PENDING' AND reserved_until <= now()
     RETURNING order_id AS "orderId"`,
    [customerId, promotionIds],
  );
  if (rows.length) {
    await db.query("UPDATE orders SET status = 'EXPIRED', updated_at = now() WHERE id = ANY($1::uuid[]) AND status = 'PENDING'", [rows.map((r) => r.orderId)]);
  }
}

/** Reserve: PENDING claims plus state rows pointing at the order. */
export async function reserve(db, { customerId, promotionIds, orderId, ttlSeconds }) {
  if (!promotionIds.length) return;
  await db.query(
    `INSERT INTO promotion_claims (customer_id, promotion_id, order_id, status, reserved_until)
     SELECT $1, unnest($2::text[]), $3, 'PENDING', now() + make_interval(secs => $4::int)`,
    [customerId, promotionIds, orderId, ttlSeconds],
  );
  await db.query(
    `UPDATE customer_promotion_state SET pending_order_id = $3, reserved_until = now() + make_interval(secs => $4::int)
     WHERE customer_id = $1 AND promotion_id = ANY($2::text[])`,
    [customerId, promotionIds, orderId, ttlSeconds],
  );
}

/** PENDING claims of an order, sorted by (customer, promotion). */
export async function pendingForOrder(db, orderId) {
  const { rows } = await db.query(
    `SELECT customer_id AS "customerId", promotion_id AS "promotionId", (reserved_until <= now()) AS expired
     FROM promotion_claims WHERE order_id = $1 AND status = 'PENDING' ORDER BY customer_id, promotion_id`,
    [orderId],
  );
  return rows;
}

/** Lock state rows for (customer, promotion) pairs in sorted order. */
export async function lockStatePairs(db, pairs) {
  if (!pairs.length) return;
  await db.query(
    `SELECT s.promotion_id FROM customer_promotion_state s
     JOIN unnest($1::text[], $2::text[]) AS p(c, pr) ON s.customer_id = p.c AND s.promotion_id = p.pr
     ORDER BY s.customer_id, s.promotion_id FOR UPDATE OF s`,
    [pairs.map((p) => p.customerId), pairs.map((p) => p.promotionId)],
  );
}

/** Confirm or cancel the PENDING claims of an order and clear the state rows that still point at it. */
export async function settleOrderClaims(db, orderId, status) {
  const pairs = await pendingForOrder(db, orderId);
  await lockStatePairs(db, pairs);
  await db.query(
    `UPDATE promotion_claims SET status = $2, redeemed_at = CASE WHEN $2 = 'REDEEMED' THEN now() END
     WHERE order_id = $1 AND status = 'PENDING'`,
    [orderId, status],
  );
  await db.query(
    `UPDATE customer_promotion_state SET pending_order_id = NULL, reserved_until = NULL,
            last_redeemed_at = CASE WHEN $2 = 'REDEEMED' THEN now() ELSE last_redeemed_at END
     WHERE pending_order_id = $1`,
    [orderId, status],
  );
}

/** Expire due reservations. Safe to run twice; never touches REDEEMED. Returns the number of claims expired. */
export async function expireDue(db, limit = 500) {
  const { rows: due } = await db.query(
    `SELECT id, customer_id AS "customerId", promotion_id AS "promotionId" FROM promotion_claims
     WHERE status = 'PENDING' AND reserved_until < now() ORDER BY customer_id, promotion_id LIMIT $1`,
    [limit],
  );
  if (!due.length) return 0;
  await lockStatePairs(db, due);
  // Re-check under the lock: a redeem may have expired or replaced the claim meanwhile.
  const { rows: gone } = await db.query(
    `UPDATE promotion_claims SET status = 'EXPIRED'
     WHERE id = ANY($1::bigint[]) AND status = 'PENDING' AND reserved_until < now()
     RETURNING order_id AS "orderId"`,
    [due.map((d) => d.id)],
  );
  if (!gone.length) return 0;
  const orderIds = gone.map((g) => g.orderId);
  await db.query(
    `UPDATE customer_promotion_state SET pending_order_id = NULL, reserved_until = NULL
     WHERE pending_order_id = ANY($1::uuid[])`,
    [orderIds],
  );
  await db.query("UPDATE orders SET status = 'EXPIRED', updated_at = now() WHERE id = ANY($1::uuid[]) AND status = 'PENDING'", [orderIds]);
  return gone.length;
}
