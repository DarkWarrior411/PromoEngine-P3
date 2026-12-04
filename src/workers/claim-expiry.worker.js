// Frees abandoned PENDING claims on a timer (spec 8.4). Safe to run on every replica.
export function createClaimExpiryWorker({ service, intervalMs, logger }) {
  let timer = null;
  let running = Promise.resolve();
  let busy = false;

  async function tick() {
    if (busy) return; // never overlap runs
    busy = true;
    try {
      const n = await service.expireClaims();
      if (n) logger?.info('claims expired', { count: n });
    } catch (err) {
      logger?.error('claim expiry failed', { error: err.message });
    } finally {
      busy = false;
    }
  }

  return {
    start() {
      timer = setInterval(() => { running = tick(); }, intervalMs);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await running;
    },
    tick,
  };
}
