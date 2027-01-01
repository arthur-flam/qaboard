/** Drawing and summing up long tables of numbers. Run with: cd webapp && npx vitest run curve_plot */
import { downsample, extent_of, is_matrix, is_numbers, coarse, mean_change, array_text, read_numbers, path_of } from '../curve_plot';

const ramp = n => Array.from({ length: n }, (_, i) => i);

describe('long tables', () => {
  it('are drawn with a few points, the ends and the peaks included', () => {
    const values = ramp(4096).map(() => 0);
    values[1234] = 5;
    const points = downsample(values, 64);
    expect(points.length).toBeLessThanOrEqual(130);
    expect(points[0][0]).toBe(0);
    expect(points.at(-1)[0]).toBe(4095);
    expect(downsample([1, 2, 3], 64)).toEqual([[0, 1], [1, 2], [2, 3]]);
    expect(path_of(ramp(4096), [0, 4095], 200, 100).length).toBeLessThan(12000);
  });
  it('have a range over all the curves', () => {
    expect(extent_of([[1, 5], [-2, 3]])).toEqual([-2, 5]);
    expect(coarse(ramp(64).map(() => ramp(64)), 16).length).toBeLessThanOrEqual(34);
  });
  it('tell vectors, matrices and the rest apart', () => {
    expect([is_matrix([[1, 2]]), is_matrix([1, 2]), is_numbers([1, 2]), is_numbers(['a']), is_numbers([]), is_numbers(3)]).toEqual([true, false, true, false, false, false]);
  });
});

describe('in words', () => {
  it('are short', () => {
    expect(array_text([1, 2, 3])).toBe('[1, 2, 3]');
    expect(array_text(ramp(33))).toBe('[0, 1, 2, … 32] (33 values)');
    expect(array_text([[1, 2, 3], [4, 5, 6]])).toBe('2×3 matrix');
  });
  it('say how far they are from the current one', () => {
    expect(mean_change([1.1, 2.2], [1, 2])).toBeCloseTo(0.1);
    expect(mean_change([1, 2], [1, 2])).toBe(0);
    expect(mean_change([1, 2, 3], [1, 2])).toBeNull();
  });
});

describe('the numbers people paste', () => {
  it.each([
    ['[1, 2.5, 3]', [1, 2.5, 3]], ['1, 2.5, 3', [1, 2.5, 3]], ['1 2.5 3', [1, 2.5, 3]], ['1\n2.5\n3', [1, 2.5, 3]],
    ['1 2\n3 4', [[1, 2], [3, 4]]], ['[[1,2],[3,4]]', [[1, 2], [3, 4]]], ['a, b', null], ['', null],
  ])('%j', (text, expected) => expect(read_numbers(text)).toEqual(expected));
});
