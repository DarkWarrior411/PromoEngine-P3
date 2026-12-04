import { idempotencyKey } from '../middleware/idempotency.js';

// HTTP only: the service owns the logic and the SQL lives in repositories.
export function createRulesController(service) {
  return {
    create: async (req, res) => res.status(201).json(await service.createDraft(req.body.name)),
    putRules: async (req, res) => res.json(await service.replaceRules(req.params.id, req.body.rules)),
    validate: async (req, res) => res.json(await service.validate(req.params.id)),
    publish: async (req, res) => {
      const out = await service.publish(req.params.id, idempotencyKey(req));
      res.status(out.status).json(out.body);
    },
  };
}
