import { hashRequest, runIdempotent } from '../../middleware/idempotency.js';

export function createVisitService({ pool, visitRepo }) {
  return {
    async recordVisit(key, { customerId, branchId, visitedAt }) {
      return runIdempotent(pool, {
        scope: 'visit',
        key,
        requestHash: hashRequest({ customerId, branchId, visitedAt: visitedAt ?? null }),
        work: async (client) => {
          const visit = await visitRepo.recordVisit(client, { customerId, branchId, visitedAt });
          const visitsThisMonth = await visitRepo.countInUtcMonth(client, customerId, visit.visitedAt);
          return {
            status: 201,
            body: {
              visitId: visit.id,
              customerId: visit.customerId,
              branchId: visit.branchId,
              visitedAt: visit.visitedAt,
              visitsThisMonth,
            },
          };
        },
      });
    },
  };
}
