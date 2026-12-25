// The numbers of the commit page's Summary and Metrics diff views.
// The backend computes the same for GET /api/v1/commit/<sha>/compare, that `qa gate` uses (backend/backend/compare.py):
// both are tested against tests/fixtures/metrics-compare.json. Change one, change the other.
import { median } from "../utils";
import { has_tolerance, within_tolerance } from "./tolerance";


// Metric values that are numbers: not strings like badges, nor missing values, nor booleans like is_failed
export const is_number = x => typeof x === 'number' && Number.isFinite(x);

// Whether two runs have the same value: also for rich metrics, objects like {text: "ok", icon: "tick"}
export const is_same_value = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export const metric_values = (outputs, key) => outputs.map(o => o.metrics?.[key]).filter(is_number);


// The runs the Summary aggregates: the finished runs, and the reference's runs on the same inputs
export const summary_outputs = (new_batch, ref_batch) => {
  const outputs_new = new_batch.filtered.outputs
    .map(id => new_batch.outputs[id])
    .filter(o => !o.is_pending)
    .filter(o => o.output_type !== "optim_iteration");
  // We only show reference runs with a matching input.
  // It's debatable, maybe we should show all, or filter also on configurations, platforms, tuning params...
  const inputs_new = new Set(outputs_new.map(o => o.test_input_path));
  const outputs_ref = ref_batch.filtered.outputs
    .map(id => ref_batch.outputs[id])
    .filter(o => inputs_new.has(o.test_input_path))
    .filter(o => !o.is_pending);
  return { outputs_new, outputs_ref };
};


// The parameters that differ between these runs (the Summary warns that it aggregates them together), e.g. a tuning
// sweep's. Parameters all the runs share, like the model's name, don't count. Only for the web app.
export const mixed_parameters = outputs => {
  const values = {};
  const collect = (params, prefix) => Object.entries(params ?? {}).forEach(([key, value]) => {
    const key_ = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object") collect(value, key_);
    else (values[key_] ??= new Set()).add(JSON.stringify(value));
  });
  outputs.forEach(o => collect(o.params, ''));
  return Object.keys(values).filter(k => values[k].size > 1 || outputs.some(o => !has_key(o.params, k)));
};

const has_key = (params, key) => {
  let value = params;
  for (const part of key.split('.')) {
    if (value === null || typeof value !== "object" || !(part in value)) return false;
    value = value[part];
  }
  return true;
};

// The share of runs that meet the metric's target, null without a target, or when we don't know which way is better
export const pass_rate = (values, metric) => {
  if (!is_number(metric.target) || values.length === 0)
    return null;
  if (metric.smaller_is_better === null || metric.smaller_is_better === undefined)
    return null;
  const passed = metric.smaller_is_better ? values.filter(x => x <= metric.target) : values.filter(x => x >= metric.target);
  return passed.length / values.length;
};

// Whether a value misses the metric's target. Never without a target, or when we don't know which way is better.
// Values and targets are both in the metric's own unit, before its `scale`
export const misses_target = (value, metric) => is_number(value) && pass_rate([value], metric) === 0;


// A change between two values: a run's and its reference run's, or the Summary's two numbers. All the views use it.
// delta_relative: like the backend's (relative_change in backend/backend/compare.py). Relative to the reference's magnitude,
// so that its sign says if the metric went up or down, also for negative values (dB, slack, energies). null from a reference
// of 0 with a change: a relative change from 0 means nothing. 0 from 0 to 0. Nothing is added to the reference to avoid
// dividing by 0: metrics can be tiny (a bit error rate of 1e-6), and their changes would look small.
// tolerated: whether it's within the metric's tolerance. Only with its definition, `metric`, and if it has one.
export const diff_cell = (metric_new, metric_ref, metric) => {
  const delta = metric_new - metric_ref;
  return {
    delta,
    delta_relative: metric_ref === 0 ? (delta === 0 ? 0 : null) : delta / Math.abs(metric_ref),
    ...(has_tolerance(metric) ? { tolerated: within_tolerance(metric_new, metric_ref, metric) } : {}),
  };
};

// Near a reference of 0, percentages are huge and say nothing ("+520,481%" from 0.0003 to 1.5): past this change (1000%),
// views show the two values, or the change itself, as they do from 0
const max_relative = 10;
// Metrics whose definition says `change: absolute` (dB, temperatures, energies) never do: "+4.7 dB", not "+12%"
export const is_absolute = metric => metric?.change === 'absolute';
export const reads_as_percent = (delta_relative, metric) => !is_absolute(metric) && is_number(delta_relative) && Math.abs(delta_relative) <= max_relative;

// Which way a change goes: 'better' | 'worse' | 'same' | 'changed' (we don't know which way is better).
// Too small to matter is the 'same': within the metric's tolerance (diff_cell needs its definition), else up to `threshold`,
// 1% except for pass/fail metrics. From 0 a change has no relative size: any change counts.
export const change_direction = ({ delta, delta_relative, tolerated }, metric, threshold = metric.target_passfail ? 0 : 0.01) => {
  const size = delta_relative ?? Math.sign(delta);
  if (size === 0 || (tolerated ?? Math.abs(size) <= threshold)) return 'same';
  if (metric.smaller_is_better === null || metric.smaller_is_better === undefined) return 'changed';
  return (size < 0) === metric.smaller_is_better ? 'better' : 'worse';
};


// How the Summary makes one number of a metric's values over the runs: the `aggregation` of its definition, else the median.
// The average when all values are 0 or 1, as pass/fail metrics have: 5 runs of 12 that pass are 42%, their median is 0.
// Like aggregation_of in backend/backend/compare.py.
export const summary_aggregation = (metric, values) => {
  if (metric.aggregation in aggregations) return metric.aggregation;
  return values.length > 0 && values.every(value => value === 0 || value === 1) ? 'average' : 'median';
};
const sum = values => values.reduce((total, value) => total + value, 0);
const aggregations = {
  median,
  average: values => values.length > 0 ? sum(values) / values.length : null,
  sum: values => values.length > 0 ? sum(values) : null,
};

// The Summary's numbers for a metric: each side's value over its runs, their change, and the share of runs that meet the target
export const summary_stats = (new_values, ref_values, metric) => {
  const aggregation = summary_aggregation(metric, [...new_values, ...ref_values]);
  const new_value = aggregations[aggregation](new_values);
  const ref_value = aggregations[aggregation](ref_values);
  return {
    aggregation,
    new_value,
    ref_value,
    ...(new_value === null || ref_value === null ? { delta: null, delta_relative: null } : diff_cell(new_value, ref_value, metric)),
    new_pc_good: pass_rate(new_values, metric),
    ref_pc_good: pass_rate(ref_values, metric),
  };
};


// How much the Summary's number of each metric changed vs the reference, relative to the larger one: from 0 to 2.
// Map(key => change), -1 without reference values, only for metrics with values. Orders those the Summary picks (keyMetrics.js).
// metrics: their definitions
export const metric_changes = (outputs_new, outputs_ref, keys, metrics = {}) => {
  const changes = new Map();
  for (const key of keys) {
    const new_values = metric_values(outputs_new, key);
    if (new_values.length === 0) continue;
    const ref_values = metric_values(outputs_ref, key);
    const { new_value, ref_value, delta } = ref_values.length > 0 ? summary_stats(new_values, ref_values, metrics[key] ?? {}) : {};
    // relative to the larger of both: also when the reference is 0
    changes.set(key, ref_values.length === 0 ? -1 : delta === 0 ? 0 : Math.abs(delta) / Math.max(Math.abs(new_value), Math.abs(ref_value)));
  }
  return changes;
};
