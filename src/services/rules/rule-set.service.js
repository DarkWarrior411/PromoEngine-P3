// Draft, validate and publish rule sets (spec 7.1, 7.2, plan 2.8).
import { withTransaction } from '../../db/pool.js';
import { hashRequest, runIdempotent } from '../../middleware/idempotency.js';
import { rulesContentHash } from '../../utils/canonical-json.js';
import { ConflictError, NotFoundError, BusinessRuleError } from '../../utils/errors.js';
import { validateRuleSet } from '../pricing/rule-validator.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const toDetails = (errors) => errors.map((e) => ({ path: e.path, message: `${e.code}: ${e.message}` }));

export function createRuleSetService({ pool, snapshots, ruleSetRepo, config }) {
  async function loadDraft(db, id, { lock = false } = {}) {
    // A malformed id is simply unknown (and would make PostgreSQL throw).
    const row = UUID_RE.test(id) ? await ruleSetRepo.findById(db, id, { lock }) : null;
    if (!row) throw new NotFoundError(`Rule set ${id} not found`, 'RULE_SET_NOT_FOUND');
    return row;
  }
  const requireDraft = (row) => {
    if (row.status !== 'DRAFT') throw new ConflictError(`Rule set ${row.id} is published and immutable`, 'RULE_SET_NOT_DRAFT');
  };

  return {
    createDraft: (name) => ruleSetRepo.createDraft(pool, name),

    // Invalid rules are rejected whole (422); the stored draft stays as it was.
    async replaceRules(id, rules) {
      if (rules.length > config.MAX_RULES) throw new BusinessRuleError(`At most ${config.MAX_RULES} rules`, 'TOO_MANY_RULES');
      const checked = validateRuleSet(rules);
      if (!checked.ok) throw new BusinessRuleError('Rule set is invalid', 'RULE_SET_INVALID', toDetails(checked.errors));
      return withTransaction(pool, async (client) => {
        requireDraft(await loadDraft(client, id, { lock: true }));
        await ruleSetRepo.replaceRules(client, id, rules);
        return { id, ruleCount: rules.length, valid: true, errors: [] };
      });
    },

    async validate(id) {
      await loadDraft(pool, id);
      const checked = validateRuleSet(await ruleSetRepo.listRules(pool, id));
      return { id, valid: checked.ok, ruleCount: checked.ok ? checked.rules.length : null, errors: checked.ok ? [] : checked.errors };
    },

    /** One transaction: validate, hash, version, flip pointer, NOTIFY. Then refresh this replica. */
    async publish(id, key) {
      const out = await runIdempotent(pool, {
        scope: 'publish', key, requestHash: hashRequest({ id }),
        work: async (client) => {
          await ruleSetRepo.lockActivePointer(client);
          requireDraft(await loadDraft(client, id, { lock: true }));
          const raw = await ruleSetRepo.listRules(client, id);
          const checked = validateRuleSet(raw);
          if (!checked.ok) throw new BusinessRuleError('Rule set is invalid', 'RULE_SET_INVALID', toDetails(checked.errors));
          const row = await ruleSetRepo.markPublished(client, {
            id, version: await ruleSetRepo.nextVersion(client), contentHash: rulesContentHash(raw),
          });
          await ruleSetRepo.setActive(client, id);
          await ruleSetRepo.notifyPublished(client, id);
          return { status: 200, body: { id, version: row.version, status: row.status, contentHash: row.contentHash, publishedAt: row.publishedAt } };
        },
      });
      await snapshots.refresh(); // after commit; other replicas learn through NOTIFY or poll
      return out;
    },
  };
}
