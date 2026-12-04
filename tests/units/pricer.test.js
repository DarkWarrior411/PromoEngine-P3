import { createPricer } from '../../src/services/pricing/pricer.js';
import { ComplexityError } from '../../src/utils/errors.js';
import { CTX, LIMITS, R, cart, compile } from './helpers.js';

const rules = [R.percent('P1', { productIds: ['A'] }, 1000), R.percent('P2', { productIds: ['B'] }, 2000)];
const args = (limits = LIMITS) => ({
  compiled: compile(rules), cart: cart(['L1', 'A', 'C', 2, 1000], ['L2', 'B', 'C', 1, 500]), context: CTX, limits, currency: 'INR',
});

describe.each([0, 2])('pricer with %i workers', (size) => {
  const pricer = createPricer({ size });
  afterAll(() => pricer.close());

  test('same result in-process and in a worker', async () => {
    const { result, stats } = await pricer.price(args());
    expect(result.totalMinor).toBe(2000 - 200 + 500 - 100);
    expect(stats.nodes).toBeGreaterThan(0);
    const again = await Promise.all([pricer.price(args()), pricer.price(args()), pricer.price(args())]);
    expect(again.map((x) => x.result.totalMinor)).toEqual([2200, 2200, 2200]);
  });

  test('node limit still gives ComplexityError', async () => {
    await expect(pricer.price(args({ ...LIMITS, MAX_SEARCH_NODES: 1 }))).rejects.toBeInstanceOf(ComplexityError);
  });
});
