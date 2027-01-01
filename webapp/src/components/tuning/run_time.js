// How long a batch's runs would take, from those of the same tests on the same commit: said before starting, for big batches first.

// Starting more runs than this asks to confirm
export const confirm_above = 500;

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const path_of = path => String(path ?? '').replace(/^\/+/, '');
const same = (path, configurations) => JSON.stringify([path_of(path), configurations ?? []]);
const add = (times, key, value) => times.set(key, [...(times.get(key) ?? []), value]);

/**
 * The seconds all the tests take, one after the other, with one set of parameters: null when we don't know for at least half of them.
 * The others count as the median test. A test's time: the median of its runs that ended well, with its configurations if some have them.
 */
export const time_of_tests = (commit, tests) => {
  const by_test = new Map(), by_path = new Map();
  for (const batch of Object.values(commit?.batches ?? {}))
    for (const run of Object.values(batch?.outputs ?? {})) {
      const time = run.metrics?.compute_time;
      if (run.output_type === 'optim_iteration' || run.is_pending || run.is_failed || typeof time !== 'number' || !(time > 0)) continue;
      add(by_test, same(run.test_input_path, run.configurations), time);
      add(by_path, path_of(run.test_input_path), time);
    }
  const known = tests.map(test => by_test.get(same(test.input_path, test.configurations)) ?? by_path.get(path_of(test.input_path)))
    .filter(Boolean).map(median);
  if (!known.length || known.length < tests.length / 2) return null;
  return known.reduce((a, b) => a + b, 0) + (tests.length - known.length) * median(known);
};

// "about 14 h": only as precise as such an estimate is
export const about = seconds => {
  if (seconds < 60) return 'under a minute';
  const [value, unit] = seconds < 90 * 60 ? [seconds / 60, 'min'] : seconds < 48 * 3600 ? [seconds / 3600, 'h'] : [seconds / 86400, 'days'];
  return `about ${value < 3 && unit === 'h' ? Math.round(value * 2) / 2 : Math.round(value)} ${unit}`;
};
