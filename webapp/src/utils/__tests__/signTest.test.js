/**
 * Whether tests moved one way more than coin tosses would.
 * Run with: cd webapp && npx vitest run src/utils/__tests__/signTest.test.js
 */
import { sign_test, could_be_chance } from '../signTest';

describe('sign_test', () => {
  it('is the exact two-sided test, like qaboard/evidence_base.py', () => {
    expect(sign_test(3, 3)).toBe(1);
    expect(sign_test(10, 0)).toBeCloseTo(2 / 1024, 12);
    expect(sign_test(3, 1)).toBeCloseTo(0.625, 12);
    expect(sign_test(1, 3)).toBeCloseTo(0.625, 12);
    // exact sums of math.comb, in Python
    expect(sign_test(230, 170)).toBeCloseTo(0.0031290161, 9);
    // thousands of tests: 2^-n is 0
    expect(sign_test(10100, 9900)).toBeCloseTo(0.15938343, 7);
    expect(sign_test(0, 0)).toBeNull();
  });

  it('says what could be chance', () => {
    expect(could_be_chance(4, 3)).toBe(true);
    expect(could_be_chance(5, 0)).toBe(true);
    expect(could_be_chance(6, 0)).toBe(false);
    expect(could_be_chance(1, 9)).toBe(false);
    // nothing moved, e.g. deterministic results, or a single test did
    expect(could_be_chance(0, 0)).toBe(false);
    expect(could_be_chance(1, 0)).toBe(false);
  });
});
