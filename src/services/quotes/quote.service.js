// Quote creation, retrieval and replay (spec 3.5, 7.3). Quotes never take claims.
import { canonicalize } from '../../utils/canonical-json.js';
import { BusinessRuleError, DependencyError, NotFoundError } from '../../utils/errors.js';
import { normalizeResult, priceCart } from '../pricing/pricing-engine.js';
import { createPricer } from '../pricing/pricer.js';

export function createQuoteService({ pool, snapshots, quoteRepo, claimRepo, visitRepo, config, logger, pricer = createPricer() }) {
  const limits = config;

  // Everything time- or customer-dependent is resolved here and stored, so replay needs no lookups.
  async function resolveContext(compiled, body) {
    const trusted = config.TRUST_CLIENT_CONTEXT;
    const asOf = trusted && body.customerContext?.asOf ? new Date(body.customerContext.asOf).toISOString() : new Date().toISOString();
    let visitsThisMonth = null;
    if (compiled.hasVisitRules) {
      visitsThisMonth = trusted && body.customerContext?.visitsThisMonth !== undefined
        ? body.customerContext.visitsThisMonth
        : await visitRepo.countInUtcMonth(pool, body.customerId, asOf);
    }
    const unavailableRuleIds = compiled.restrictedRuleIds.length
      ? await claimRepo.findUnavailable(pool, body.customerId, compiled.restrictedRuleIds)
      : [];
    return { asOf, visitsThisMonth, unavailableRuleIds };
  }

  const view = (id, result) => ({ quoteId: id, ...result });

  return {
    async createQuote(body) {
      if (body.currency !== undefined && body.currency !== config.CURRENCY) {
        throw new BusinessRuleError(`Currency must be ${config.CURRENCY}`, 'CURRENCY_MISMATCH');
      }
      const snap = snapshots.current(); // read once; the whole quote uses this one version
      if (!snap) throw new DependencyError('No rule set is active', 'NO_ACTIVE_RULE_SET');
      const context = await resolveContext(snap.compiled, body);
      const started = process.hrtime.bigint();
      const { result, stats } = await pricer.price({ compiled: snap.compiled, cart: body.cart, context, limits, currency: config.CURRENCY });
      const { id } = await quoteRepo.insert(pool, {
        customerId: body.customerId, branchId: body.branchId, ruleSetId: snap.ruleSetId, ruleVersion: snap.version,
        contentHash: snap.contentHash, cartSnapshot: { cart: body.cart, context, currency: config.CURRENCY }, result,
      });
      logger?.info('quote', {
        quoteId: id, ruleVersion: snap.version, candidates: stats.candidates, nodes: stats.nodes,
        pruned: stats.pruned, pricingMs: Number(process.hrtime.bigint() - started) / 1e6,
      });
      return view(id, result);
    },

    async getQuote(id) {
      const q = await quoteRepo.findById(pool, id);
      if (!q) throw new NotFoundError(`Quote ${id} not found`, 'QUOTE_NOT_FOUND');
      return { ...view(q.id, q.result), customerId: q.customerId, branchId: q.branchId, createdAt: q.createdAt, context: q.cartSnapshot.context };
    },

    /** Re-price with the stored cart, stored context and the quote's own rule version. No writes. */
    async replayQuote(id) {
      const q = await quoteRepo.findById(pool, id);
      if (!q) throw new NotFoundError(`Quote ${id} not found`, 'QUOTE_NOT_FOUND');
      const compiled = await snapshots.loadCompiledById(q.ruleSetId);
      if (compiled.contentHash !== q.contentHash) throw new Error(`Rule set hash differs from quote ${id}`);
      const { cart, context, currency } = q.cartSnapshot;
      const replayed = normalizeResult(priceCart({ compiled, cart, context, limits, currency }));
      return {
        quoteId: q.id, ruleSetVersion: q.ruleVersion, contentHash: q.contentHash,
        matchesOriginal: canonicalize(replayed) === canonicalize(q.result),
        totalMinor: replayed.totalMinor, originalTotalMinor: q.totalMinor, trace: replayed.trace, result: replayed,
      };
    },
  };
}
