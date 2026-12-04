import os from 'node:os';
import { z } from 'zod';

const int = (def) => z.coerce.number().int().positive().default(def);

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  REPLICA_ID: z.string().min(1).default('local'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
  CURRENCY: z.string().length(3).default('INR'),
  CURRENCY_EXPONENT: z.coerce.number().int().min(0).max(4).default(2),
  PG_POOL_MAX: int(10),
  // Pricing threads; 0 prices in-process. Default: cores - 1.
  PRICING_WORKERS: z.coerce.number().int().min(0).default(Math.max(0, os.availableParallelism() - 1)),
  POLL_MS: int(1000),
  QUOTE_TTL_MINUTES: int(30),
  CLAIM_TTL_SECONDS: int(900),
  EXPIRY_INTERVAL_MS: int(30000),
  SHUTDOWN_GRACE_MS: int(10000),
  BODY_LIMIT: z.string().min(1).default('256kb'),
  ADMIN_BODY_LIMIT: z.string().min(1).default('5mb'),
  // Env values are strings: only the exact text "true" turns this on.
  TRUST_CLIENT_CONTEXT: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  MAX_LINES: int(100),
  MAX_QTY_PER_LINE: int(1000),
  MAX_UNITS: int(500),
  MAX_UNIT_PRICE_MINOR: int(10_000_000_000),
  MAX_RULES: int(2000),
  MAX_CANDIDATES: int(5000),
  MAX_SEARCH_NODES: int(1_000_000),
});

/** Parse and freeze config. Throws one error that lists every bad key. */
export function loadConfig(source = process.env) {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const list = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment: ${list}`);
  }
  return Object.freeze(parsed.data);
}
