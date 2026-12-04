export function createQuotesController(service) {
  return {
    create: async (req, res) => res.status(201).json(await service.createQuote(req.body)),
    get: async (req, res) => res.json(await service.getQuote(req.params.id)),
    replay: async (req, res) => res.json(await service.replayQuote(req.params.id)),
  };
}
