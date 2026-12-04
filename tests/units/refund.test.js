import { computeRefund } from '../../src/services/redemption/refund.js';
import { allocateLargestRemainder } from '../../src/services/pricing/discount-allocator.js';

describe('computeRefund', () => {
  test('returning the line that took the 334 share refunds 666', () => {
    const shares = allocateLargestRemainder(1000, [1000, 1000, 1000]);
    const line = { allocations: [{ unitId: 'L3#1', grossMinor: 1000, itemDiscountMinor: 0, orderDiscountMinor: shares[2] }] };
    expect(computeRefund(line, ['L3#1'])).toEqual({ refundMinor: 666, units: [{ unitId: 'L3#1', refundMinor: 666 }] });
  });

  test('one of three units uses its stored per-unit values', () => {
    const line = {
      allocations: [
        { unitId: 'L1#1', grossMinor: 1000, itemDiscountMinor: 100, orderDiscountMinor: 33 },
        { unitId: 'L1#2', grossMinor: 1000, itemDiscountMinor: 100, orderDiscountMinor: 33 },
        { unitId: 'L1#3', grossMinor: 1000, itemDiscountMinor: 100, orderDiscountMinor: 34 },
      ],
    };
    expect(computeRefund(line, ['L1#3']).refundMinor).toBe(866);
    expect(computeRefund(line, ['L1#2', 'L1#1']).units.map((u) => u.unitId)).toEqual(['L1#1', 'L1#2']);
  });

  test('unknown or duplicate units are rejected', () => {
    const line = { allocations: [{ unitId: 'A#1', grossMinor: 5, itemDiscountMinor: 0, orderDiscountMinor: 0 }] };
    expect(() => computeRefund(line, ['A#2'])).toThrow(RangeError);
    expect(() => computeRefund(line, ['A#1', 'A#1'])).toThrow(RangeError);
  });
});
