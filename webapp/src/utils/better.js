// Which way a metric is better: the one place that compares values by it. Smaller, larger, or the closest to a `best` value that
// isn't an end: 0 for a signed error (a bias in mm, ms late), 1 for a frequency bias.
//
// `best` wins over smaller_is_better, which is then null (metrics_fill_defaults in ../utils.js): code that only reads
// smaller_is_better shows neutral colors rather than the wrong way. What people read is the signed value, what is compared is its
// distance to the best one. Like qaboard/best_value.py: both are tested on tests/fixtures/metrics/best-value.json.
// No imports: ../components, ../selectors... all use it.

const is_number = x => typeof x === 'number' && Number.isFinite(x);

export const has_best = metric => is_number(metric?.best);

// Whether we know which way is better
export const has_direction = metric => has_best(metric) || metric?.smaller_is_better === true || metric?.smaller_is_better === false;

// A number that is always better when smaller, for metrics with a direction
export const cost = (value, metric) => has_best(metric) ? Math.abs(value - metric.best) : metric.smaller_is_better ? value : -value;

// As good as each other: 0.85 and 1.15 are as far from 1, but not in floating point
export const as_good = (a, b, metric) => {
  const [x, y] = [cost(a, metric), cost(b, metric)];
  return has_best(metric) ? Math.abs(x - y) <= 1e-9 * Math.max(x, y, Math.abs(metric.best)) : x === y;
};

// The target says how far from the best value is fine, on both sides
export const meets_target = (value, metric) => cost(value, metric) <= cost(metric.target, metric) || as_good(value, metric.target, metric);

// 'better' | 'worse', null when it's as good, or when we don't know which way is better
export const verdict = (value, value_ref, metric) => {
  if (!has_direction(metric) || as_good(value, value_ref, metric)) return null;
  return cost(value, metric) < cost(value_ref, metric) ? 'better' : 'worse';
};

// How much better, relative to the reference: 0.1 is 10% better. With a best value, 10% closer to it; from it, any change is
// 100% worse. For colors.
export const improvement = (value, value_ref, metric) => {
  if (!has_best(metric)) {
    const change = value_ref === 0 ? Math.sign(value) : (value - value_ref) / Math.abs(value_ref);
    return metric.smaller_is_better ? -change : change;
  }
  if (as_good(value, value_ref, metric)) return 0;
  const from = cost(value_ref, metric), to = cost(value, metric);
  return from === 0 ? -Math.sign(to) : (from - to) / from;
};

// The best of some values
export const best_of = (values, metric) => values.reduce((best, value) => cost(value, metric) < cost(best, metric) ? value : best);

// "Lower is better.", or "The closest to 0 mm is best." show(value): a value as people read it
export const direction_words = (metric, show) => !has_direction(metric) ? null
  : has_best(metric) ? `The closest to ${show(metric.best)} is best.`
    : metric.smaller_is_better ? 'Lower is better.' : 'Higher is better.';

// "≤ 10 ms", "± 2 mm" from a best value of 0, "1 ± 0.1"
export const target_words = (metric, show, target = metric.target) => {
  if (!has_best(metric)) return `${has_direction(metric) ? (metric.smaller_is_better ? '≤ ' : '≥ ') : ''}${show(target)}`;
  // without the noise of floating point: 1.1 - 1 is 0.10000000000000009
  return `${metric.best === 0 ? '' : `${show(metric.best)} `}± ${show(Number(Math.abs(target - metric.best).toPrecision(12)))}`;
};
