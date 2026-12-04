import { idempotencyKey } from '../middleware/idempotency.js';

export function createOrdersController(service) {
  const send = (res, out) => res.status(out.status).json(out.body);
  return {
    redeem: async (req, res) => send(res, await service.redeem(req.params.id, idempotencyKey(req), req.body ?? {})),
    confirm: async (req, res) => send(res, await service.confirm(req.params.id, idempotencyKey(req))),
    cancel: async (req, res) => send(res, await service.cancel(req.params.id, idempotencyKey(req))),
    refundPreview: async (req, res) => res.json(await service.refundPreview(req.params.id, req.body.unitIds)),
  };
}
