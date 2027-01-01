// Vectors and matrices tuned as a whole, like for qa optimize (tests/test_tuning_curves.py)
import fixture from "../../../../../tests/fixtures/curves.json";
import { CURVE_FAMILIES, check_curve, parse_curve, decode, preview, from_description } from "../curves";

const close = (value, expected) => {
  const a = value.flat(), b = expected.flat();
  expect(a).toHaveLength(b.length);
  a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(1.5e-5 * Math.abs(b[i]) + 1e-9));
};

test.each(fixture.curves)('$what', ({ spec, describe, decoded }) => {
  expect(check_curve('c', spec)).toEqual([]);
  const curve = parse_curve('c', spec);
  expect(curve).toEqual(describe);
  // the batch's data have what Python described: read the same
  for (const { knobs, value } of decoded)
    for (const c of [curve, describe]) close(decode(c, knobs), value);
});

test.each(fixture.errors)('wrong: %j', (spec, message) => {
  expect(check_curve('c', spec)).toEqual([message]);
  expect(() => parse_curve('c', spec)).toThrow(message);
});

test.each(fixture.descriptions)('from params(): %j', (description, spec, expected) => {
  expect(from_description(description, spec)).toEqual(expected);
});

test('the families people can choose are those it accepts', () => {
  const [message] = check_curve('c', { value: [1, 2, 3.5], curve: 'zzz' });
  expect(message).toContain(`one of ${CURVE_FAMILIES.map(f => f.id).join(', ')}, not`);
});

describe('preview', () => {
  test.each(fixture.curves)('$what', ({ spec }) => {
    const { curve, current, low, high, samples, points } = preview('c', spec);
    const lowest = low.flat(), highest = high.flat();
    for (const shown of [...samples, ...(current ? [current] : [])])
      shown.flat().forEach((v, i) => {
        expect(v).toBeGreaterThanOrEqual(lowest[i]);
        expect(v).toBeLessThanOrEqual(highest[i]);
      });
    expect(points.length > 0).toBe(!['tone', 'basis'].includes(curve.curve));
  });

  test('the envelope and the points of a noise profile', () => {
    const { low, high, points } = preview('c', { value: [1, 2, 4, 8, 16, 32], around: 0.5, points: 3, integer: false });
    expect(low).toEqual([0.5, 1, 2, 4, 8, 16]);
    expect(high).toEqual([1.5, 3, 6, 12, 24, 48]);
    expect(points).toEqual([{ name: 'c[0]', at: 0, value: 1 }, { name: 'c[3]', at: 3, value: 8 }, { name: 'c[5]', at: 5, value: 32 }]);
  });

  test('the envelope of vectors that work against each other', () => {
    const { low, high } = preview('c', { value: [0.5, 10], basis: [[1, 1], [-1, 1]], around: 0.1 });
    expect(low).toEqual([-1.5, 8]);
    expect(high).toEqual([2.5, 12]);
  });
});
