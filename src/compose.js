// Wires repositories, services and the worker. server.js and the tests share it.
import * as ruleSetRepo from './repositories/rule-set.repository.js';
import * as quoteRepo from './repositories/quote.repository.js';
import * as visitRepo from './repositories/visit.repository.js';
import * as claimRepo from './repositories/claim.repository.js';
import * as orderRepo from './repositories/order.repository.js';
import { createSnapshotProvider } from './services/rules/snapshot-provider.js';
import { createRuleSetService } from './services/rules/rule-set.service.js';
import { createQuoteService } from './services/quotes/quote.service.js';
import { createRedemptionService } from './services/redemption/redemption.service.js';
import { createVisitService } from './services/visits/visit.service.js';
import { createClaimExpiryWorker } from './workers/claim-expiry.worker.js';

/** `repos` lets a test replace one repository (for example to force a failure). */
export function createRuntime({ pool, config, logger, listen = true, repos = {}, pricer }) {
  const r = { ruleSetRepo, quoteRepo, visitRepo, claimRepo, orderRepo, ...repos };
  const snapshots = createSnapshotProvider({
    pool, databaseUrl: config.DATABASE_URL, pollMs: config.POLL_MS, ruleSetRepo: r.ruleSetRepo, logger, replicaId: config.REPLICA_ID, listen,
  });
  const redemption = createRedemptionService({ pool, snapshots, config, quoteRepo: r.quoteRepo, orderRepo: r.orderRepo, claimRepo: r.claimRepo, logger });
  const services = {
    ruleSets: createRuleSetService({ pool, snapshots, ruleSetRepo: r.ruleSetRepo, config }),
    quotes: createQuoteService({ pool, snapshots, quoteRepo: r.quoteRepo, claimRepo: r.claimRepo, visitRepo: r.visitRepo, config, logger, pricer }),
    redemption,
    visits: createVisitService({ pool, visitRepo: r.visitRepo }),
  };
  const worker = createClaimExpiryWorker({ service: redemption, intervalMs: config.EXPIRY_INTERVAL_MS, logger });
  return { snapshots, services, worker };
}
