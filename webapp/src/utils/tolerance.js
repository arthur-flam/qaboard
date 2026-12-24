// A metric's tolerance: how much it may change before anyone cares. Smaller changes are neither better nor worse.
// "2%" is relative to the reference's value; a number, 0.05, is in the metric's own unit (before `scale`), like `target`.
// The server and `qa` have the same rule, qaboard/tolerance.py, tested on tests/fixtures/tolerance.json.
// Design: "Tolerance, not noise" in docs/rfcs/metrics.md

const rounding = 1e-9;
const is_number = x => typeof x === 'number' && Number.isFinite(x);

// "2%" or 0.05 as the server keeps them, null when it isn't a tolerance. Numbers as texts are read as numbers.
export const clean_tolerance = value => {
  if (typeof value === 'string') {
    const text = value.trim();
    const is_percentage = text.endsWith('%');
    const digits = (is_percentage ? text.slice(0, -1) : text).trim();
    const number = digits === '' ? NaN : Number(digits);
    if (!Number.isFinite(number) || number < 0) return null;
    return is_percentage ? `${Number(number.toPrecision(6))}%` : number;
  }
  return is_number(value) && value >= 0 ? value : null;
};

export const has_tolerance = metric => clean_tolerance(metric?.tolerance) !== null;

// Whether the change is too small to matter. false without a tolerance, whatever the change.
export const within_tolerance = (value, ref_value, metric) => {
  if (!is_number(value) || !is_number(ref_value)) return false;
  const tolerance = clean_tolerance(metric?.tolerance);
  if (tolerance === null) return false;
  const allowed = typeof tolerance === 'string' ? parseFloat(tolerance) / 100 * Math.abs(ref_value) : tolerance;
  return Math.abs(value - ref_value) <= allowed + rounding * Math.max(Math.abs(value), Math.abs(ref_value));
};

// Whether a change is worth a color or a place: over the metric's tolerance, else, for metrics without one, larger than
// `threshold`, a relative change (what each view uses). from 0, delta_relative is null: any change is
export const is_notable = (value, ref_value, delta_relative, metric, threshold) => {
  if (value === ref_value) return false;
  if (has_tolerance(metric)) return !within_tolerance(value, ref_value, metric);
  return delta_relative === null || !Number.isFinite(delta_relative) || Math.abs(delta_relative) > threshold;
};
