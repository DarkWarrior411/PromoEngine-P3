// Redeem, confirm, cancel, expire (spec 8, plan 2.9). One transaction each; DB clock for all time checks.
import { withTransaction } from '../../db/pool.js';
import { hashRequest, runIdempotent } from '../../middleware/idempotency.js';
import { ConflictError, DependencyError, NotFoundError } from '../../utils/errors.js';
import { normalizeResult, priceCart } from '../pricing/pricing-engine.js';
import { computeRefund } from './refund.js';

const MAX_ROUNDS = 5;

/** Lock order differs between paths (reprice rounds, settle, expiry), so 40P01 is possible. Retry the whole transaction once. */
async function retryOnDeadlock(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err?.code !== '40P01') throw err;
    return fn();
  }
}

export function createRedemptionService({ pool, snapshots, config, quoteRepo, orderRepo, claimRepo, logger }) {
  const restrictedIn = (compiled, result) => result.trace.applied
    .map((a) => a.rule).filter((id) => compiled.rulesById.get(id)?.limitDays != null).sort();

  /** Lock the restricted rules' state rows; reprice without the taken ones until all that remain are held. */
  async function reserveWithReprice(client, quote, compiled) {
    const { cart, context, currency } = quote.cartSnapshot;
    const excluded = new Map();
    let result = quote.result;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const ids = restrictedIn(compiled, result);
      if (!ids.length) return { result, excluded, ids };
      await claimRepo.ensureState(client, quote.customerId, ids);
      const taken = (await claimRepo.stateRows(client, quote.customerId, ids, { lock: true }))
        .filter((r) => r.unavailable).map((r) => r.promotionId);
      if (!taken.length) return { result, excluded, ids };
      // Locks already held stay held, so each round only shrinks the set of rules in play.
      for (const id of taken) excluded.set(id, 'CUSTOMER_LIMIT_UNAVAILABLE');
      result = normalizeResult(priceCart({ compiled, cart, context, excluded, limits: config, currency }));
    }
    throw new DependencyError('Customer promotion state kept changing; retry', 'REDEMPTION_CONTENTION');
  }

  async function redeemWork(client, quoteId) {
    const quote = await quoteRepo.findById(client, quoteId, { lock: true, ttlMinutes: config.QUOTE_TTL_MINUTES });
    if (!quote) throw new NotFoundError(`Quote ${quoteId} not found`, 'QUOTE_NOT_FOUND');
    if (await orderRepo.findByQuoteId(client, quote.id)) throw new ConflictError('Quote already has an order', 'ORDER_ALREADY_EXISTS');
    if (quote.expired) throw new ConflictError('Quote has expired', 'QUOTE_EXPIRED');

    const compiled = await snapshots.loadCompiledById(quote.ruleSetId, client); // own version; same client, so no 2nd connection
    const { result, excluded, ids } = await reserveWithReprice(client, quote, compiled);
    const requiresCustomerAcceptance = excluded.size > 0;

    const orderId = await orderRepo.insertPending(client, { quoteId: quote.id, customerId: quote.customerId, result, requiresCustomerAcceptance });
    const productOf = new Map(quote.cartSnapshot.cart.lines.map((l) => [l.lineId, l.productId]));
    await orderRepo.insertLines(client, orderId, result.lines.map((l) => ({ ...l, productId: productOf.get(l.lineId) })));
    await claimRepo.expireStale(client, quote.customerId, ids);
    await claimRepo.reserve(client, { customerId: quote.customerId, promotionIds: ids, orderId, ttlSeconds: config.CLAIM_TTL_SECONDS });
    if (requiresCustomerAcceptance) logger?.info('redemption repriced', { quoteId: quote.id, excluded: [...excluded.keys()] });

    return {
      status: 201,
      body: {
        orderId, status: 'PENDING', totalMinor: result.totalMinor, originalTotalMinor: quote.totalMinor,
        requiresCustomerAcceptance, trace: result.trace,
      },
    };
  }

  /** Lock the order, require PENDING, then run the claim change. */
  async function settle(client, orderId, status, claimStatus) {
    const order = await orderRepo.findById(client, orderId, { lock: true });
    if (!order) throw new NotFoundError(`Order ${orderId} not found`, 'ORDER_NOT_FOUND');
    if (order.status !== 'PENDING') throw new ConflictError(`Order is ${order.status}`, 'ORDER_STATE_INVALID');
    if (claimStatus === 'REDEEMED' && (await claimRepo.pendingForOrder(client, orderId)).some((c) => c.expired)) {
      throw new ConflictError('Reservation has expired', 'CLAIM_EXPIRED');
    }
    await claimRepo.settleOrderClaims(client, orderId, claimStatus);
    await orderRepo.setStatus(client, orderId, status);
    return { status: 200, body: { orderId, status, totalMinor: order.totalMinor } };
  }

  return {
    redeem: (quoteId, key, body) => retryOnDeadlock(() => runIdempotent(pool, {
      scope: 'redeem', key, requestHash: hashRequest({ quoteId, body }), work: (client) => redeemWork(client, quoteId),
    })),
    confirm: (orderId, key) => retryOnDeadlock(() => runIdempotent(pool, {
      scope: 'confirm', key, requestHash: hashRequest({ orderId }), work: (client) => settle(client, orderId, 'CONFIRMED', 'REDEEMED'),
    })),
    cancel: (orderId, key) => retryOnDeadlock(() => runIdempotent(pool, {
      scope: 'cancel', key, requestHash: hashRequest({ orderId }), work: (client) => settle(client, orderId, 'CANCELLED', 'CANCELLED'),
    })),

    /** Release due reservations. Returns the number of claims expired. */
    async expireClaims() {
      let total = 0;
      for (;;) {
        const n = await retryOnDeadlock(() => withTransaction(pool, (client) => claimRepo.expireDue(client)));
        total += n;
        if (n < 500) return total;
      }
    },

    /** Refund from the stored per-unit allocations of a confirmed order. */
    async refundPreview(orderId, unitIds) {
      const order = await orderRepo.findById(pool, orderId);
      if (!order) throw new NotFoundError(`Order ${orderId} not found`, 'ORDER_NOT_FOUND');
      if (order.status !== 'CONFIRMED') throw new ConflictError(`Order is ${order.status}`, 'ORDER_STATE_INVALID');
      const lines = await orderRepo.listLines(pool, orderId);
      const wanted = new Set(unitIds);
      let refundMinor = 0;
      const units = [];
      for (const line of lines) {
        const ids = line.allocations.map((u) => u.unitId).filter((u) => wanted.has(u));
        if (!ids.length) continue;
        const r = computeRefund(line, ids);
        refundMinor += r.refundMinor;
        units.push(...r.units);
        ids.forEach((u) => wanted.delete(u));
      }
      if (wanted.size) throw new NotFoundError(`Unknown units: ${[...wanted].sort().join(',')}`, 'UNIT_NOT_FOUND');
      return { orderId, refundMinor, units: units.sort((a, b) => (a.unitId < b.unitId ? -1 : 1)) };
    },
  };
}
