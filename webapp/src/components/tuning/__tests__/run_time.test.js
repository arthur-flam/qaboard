/**
 * How long a batch's runs would take.
 * Run with: cd webapp && npm test -- run_time
 */
import { about, time_of_tests } from '../run_time';

const run = (test_input_path, compute_time, more = {}) => ({ test_input_path, configurations: ['base'], metrics: { compute_time }, is_failed: false, is_pending: false, ...more });
const commit = (...runs) => ({ batches: { default: { outputs: Object.fromEntries(runs.map((r, i) => [i, r])) } } });
const test = (input_path, configurations = ['base']) => ({ input_path, configurations });

describe('time_of_tests', () => {
  it("adds up the tests' times, the median when they ran several times", () => {
    expect(time_of_tests(commit(run('a', 10), run('a', 12), run('a', 90), run('b', 5)), [test('a'), test('b')])).toBe(17);
  });
  it('prefers the runs with the same configurations', () => {
    const ran = commit(run('a', 10), run('a', 100, { configurations: ['slow'] }));
    expect(time_of_tests(ran, [test('a')])).toBe(10);
    expect(time_of_tests(ran, [test('a', ['slow'])])).toBe(100);
    expect(time_of_tests(ran, [test('a', ['other'])])).toBe(55);
  });
  it('ignores runs that failed or wait, and evaluations', () => {
    expect(time_of_tests(commit(run('a', 1, { is_failed: true }), run('a', 2, { is_pending: true }), run('a', 3, { output_type: 'optim_iteration' })), [test('a')])).toBeNull();
  });
  it('completes up to half of the tests with the median one, and says nothing when it knows fewer', () => {
    expect(time_of_tests(commit(run('a', 10)), [test('a'), test('b')])).toBe(20);
    expect(time_of_tests(commit(run('a', 10)), [test('a'), test('b'), test('c')])).toBeNull();
    expect(time_of_tests(undefined, [test('a')])).toBeNull();
  });
});

it('about: as precise as an estimate is', () => {
  expect([20, 300, 5000, 9000, 50400, 400000].map(about)).toEqual(['under a minute', 'about 5 min', 'about 83 min', 'about 2.5 h', 'about 14 h', 'about 5 days']);
});
