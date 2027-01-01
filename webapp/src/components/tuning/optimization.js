// What the web app understands of an automated tuning (`qa optimize`, `qaboard.tune()`): its evaluations, its search space, how it went,
// and what people could do next. Pure functions, for OptimizationReport.jsx.
//
// What's sent (qaboard/tuning/report.py, docs/design/auto-tuning.md):
// - one output per evaluation, with output_type "optim_iteration": the parameters it tried (extra_parameters), and as metrics its
//   `iteration` (1-based), the mean of every metric of its runs, and the `objective` the search lowers: how much worse than the
//   current values, so -0.05 is 5% better. Absent when the evaluation failed. `data.tuning` says whether it's the baseline (the current
//   values), what it breaks of the limits, or why it failed.
// - the batch's data: how the search stands (`optimization_status`...), what it searches (`optimization_config`), what its model learned
//   (`importances`, `optimization_model`), and the best.
// - when the metrics are noisy (`noisy: true`): `optimization_noise`, the best without its luck, and the evaluations that ran its values.
// Batches tuned before December 2026 have another objective, a sum of metrics, and compare with nothing: `relative` is false. They open, no more.
import { is_number, is_object } from '../../utils/types';
import { mean_change } from './curve_plot';


// The evaluations, by iteration. (`scores`: when a search resumed with other limits or weights, what its earlier evaluations are worth now)
export const iterations = (outputs, scores = {}) => Object.values(outputs ?? {})
  .filter(o => o.output_type === 'optim_iteration' && is_number(o.metrics?.iteration))
  .map(o => {
    const { iteration } = o.metrics;
    const tuning = o.data?.tuning ?? {};
    const score = scores?.[iteration] ?? { objective: o.metrics.objective, feasible: tuning.feasible, violations: tuning.violations };
    const objective = is_number(score.objective) ? score.objective : null;
    return {
      id: o.id,
      iteration,
      objective,
      failed: !!o.is_failed || objective === null,
      failure: tuning.failure ?? null,
      baseline: !!tuning.baseline,
      // noisy metrics: the evaluation that ran these values first
      repeats: tuning.repeats ?? null,
      feasible: score.feasible !== false,
      violations: score.violations ?? {},
      params: o.extra_parameters ?? {},
      metrics: o.metrics,
    };
  })
  .sort((a, b) => a.iteration - b.iteration);

// The parameters searched: [{name, type: integer|real|categorical|curve, low, high, log, step, choices, curve, value (what it is now), unit, description}]
// Old batches don't say: we take the parameters that changed, and the range they covered.
export const search_space = (data, evaluations) => {
  const described = data?.optimization_config?.search_space;
  if (Array.isArray(described) && described.length > 0) return described;
  const values = {};
  for (const e of evaluations)
    for (const [name, value] of Object.entries(e.params))
      (values[name] ??= []).push(value);
  return Object.entries(values)
    .filter(([, v]) => new Set(v.map(x => JSON.stringify(x))).size > 1)
    .map(([name, v]) => {
      if (v.every(is_number))
        return { name, type: v.every(Number.isInteger) ? 'integer' : 'real', low: Math.min(...v), high: Math.max(...v), log: false, inferred: true };
      return { name, type: 'categorical', choices: [...new Map(v.map(x => [JSON.stringify(x), x])).values()], inferred: true };
    });
};

// Where a value sits in a parameter's range, from 0 to 1 (log-scaled for log parameters)
export const position = (dimension, value) => {
  if (!is_number(value) || !is_number(dimension.low) || !is_number(dimension.high)) return null;
  const { low, high, log } = dimension;
  if (log && low > 0 && value > 0) return (Math.log(value) - Math.log(low)) / (Math.log(high) - Math.log(low));
  return high === low ? 0.5 : (value - low) / (high - low);
};

// Running, done, stopped early... `null` when we can't tell (old batches, without a status)
const statuses = ['running', 'done', 'stopped_early', 'failed', 'interrupted'];
export const status = (data, completed) => {
  const s = data?.optimization_status;
  if (statuses.includes(s)) return s;
  if (is_number(data?.iterations) && completed >= data.iterations) return 'done';
  return null;
};

// How far an evaluation is from respecting the limits: 0 when it does
const over_limits = (e, constraints) => e.feasible ? 0 : Object.entries(e.violations).reduce((sum, [metric, over]) => {
  const { min, max } = constraints?.[metric] ?? {};
  return sum + Math.max(0, over) / (Math.abs(max ?? min ?? 1) || 1);
}, 0) || Infinity;

// The search's progress and results
export const summarize = (data, evaluations) => {
  const config = data?.optimization_config ?? {};
  const completed = evaluations.filter(e => !e.failed);
  const failed = evaluations.filter(e => e.failed);
  // what scores are changes from: the evaluation of the current values, or the first that worked
  const relative = is_object(config.reference) && Object.keys(config.reference).length > 0;
  const baseline = completed.find(e => e.baseline) ?? null;
  const reference = baseline ?? completed[0] ?? null;
  // those that respect the limits first, then the closest to
  let best = null, last_improvement = null;
  for (const e of completed) {
    const over = over_limits(e, config.constraints), best_over = best && over_limits(best, config.constraints);
    if (!best || over < best_over || (over === best_over && e.objective < best.objective)) {
      best = e;
      last_improvement = e.iteration;
    }
  }
  // noisy metrics: the best measure may only be the luckiest. The search says which values it believes in, what to expect of them, and how
  // often they ran. Found when they first ran: running them again isn't finding nothing better.
  const noise = is_object(data?.optimization_noise) ? data.optimization_noise : null;
  const believed = noise?.best && completed.find(e => e.iteration === noise.best.iteration);
  if (believed) {
    best = believed;
    last_improvement = Math.min(believed.iteration, ...(noise.best.evaluations ?? []));
  }
  const expected = believed && is_number(noise.best.expected) ? noise.best.expected : best?.objective ?? null;
  const budget = is_number(data?.iterations) ? data.iterations : null;
  const last = evaluations.length > 0 ? evaluations[evaluations.length - 1].iteration : 0;
  // Pareto mode: the search improves when the front of best trade-offs changes, i.e. when an evaluation joins it
  const pareto = !!config.pareto;
  const front = (data?.pareto_front ?? []).map(p => p.iteration);
  if (pareto && front.length > 0) last_improvement = Math.max(...front);
  const model = data?.optimization_model ?? {};
  return {
    status: status(data, evaluations.length),
    // every combination was tried
    exhausted: data?.optimization_stop_reason === 'exhausted',
    budget,
    evaluated: evaluations.length,
    last,
    completed: completed.length,
    failed: failed.map(e => e.iteration),
    failures: failed.filter(e => e.failure).map(e => ({ iteration: e.iteration, failure: String(e.failure) })),
    over_limits: completed.filter(e => !e.feasible).length,
    limited: Object.keys(config.constraints ?? {}).length > 0,
    relative,
    baseline,
    reference,
    best,
    // its score, without its luck when the metrics are noisy
    expected,
    // {measured, times: how many evaluations ran the best values}
    confirmed: believed ? { measured: believed.objective, times: noise.best.evaluations?.length ?? 1 } : null,
    // `noisy: true`, and the same values always measured the same
    not_noisy: noise?.identical === true,
    // what it won: 0.05 is 5% better. (before, a difference of sums of metrics)
    gain: best && reference ? (relative ? -expected : reference.objective - best.objective) : null,
    last_improvement,
    since_improvement: last_improvement === null ? null : last - last_improvement,
    startup: config.sampler === 'random' ? null : (config.n_startup_trials ?? null),
    sampler: config.sampler ?? null,
    parallel: config.parallel_sampling ?? 1,
    early_stopping: config.early_stopping ?? null,
    // started by a script, with qaboard.tune(): only it can go on. All its runs are in the batch.
    sdk: config.sdk === true,
    pareto,
    front,
    importances: data?.importances ?? null,
    effects: model.effects ?? {},
    // what the next evaluation may win, says the model. Not when limits are the problem: it isn't about them
    expected_gain: relative && !pareto && best?.feasible && is_number(model.expected_gain) ? model.expected_gain : null,
    notes: config.notes ?? [],
    started_at: data?.optimization_started_at ?? null,
    ended_at: data?.optimization_ended_at ?? null,
  };
};

/** "4.2% better", "12% worse", "the same", from a score */
export const change_text = score => {
  if (!is_number(score)) return '—';
  const percent = Math.abs(score) * 100;
  if (percent < 0.005) return 'the same';
  return `${Number(percent.toPrecision(percent < 1 ? 2 : 3)).toLocaleString('en', { maximumFractionDigits: 2 })}% ${score < 0 ? 'better' : 'worse'}`;
};

/** What the project uses today for a parameter, when something says so */
export const current_value = (dimension, summary) => dimension.value ?? dimension.curve?.value ?? (summary.baseline?.params?.[dimension.name]);

// The search worth a few more evaluations: at least this much more to win with the next one
const WORTH_IT = 0.01;
// It converged: less to win than this share of what was won so far, or than 0.05% of the metrics. The rule of `early_stopping: true`, in qaboard/tuning/search.py
const CONVERGED_SHARE = 0.01, CONVERGED_GAIN = 0.0005;
// The other metrics that got worse by more than this
const MUCH_WORSE = 0.05;

/**
 * The metrics nobody asked about that the best values make worse: [{metric, change: 0.12 (12% worse), from, to}]. Only those whose direction
 * is declared: a guess isn't enough to worry people.
 */
export const also_worse = (summary, available_metrics, asked = []) => {
  const { best, reference } = summary;
  if (!summary.relative || !best || !reference || best === reference) return [];
  return Object.entries(best.metrics).flatMap(([metric, to]) => {
    const definition = available_metrics?.[metric];
    const from = reference.metrics[metric];
    if (asked.includes(metric) || ['iteration', 'objective'].includes(metric) || !is_number(to) || !is_number(from) || !from) return [];
    if (typeof definition?.smaller_is_better !== 'boolean' || definition.direction_guessed) return [];
    const change = (to - from) / Math.abs(from) * (definition.smaller_is_better ? 1 : -1);
    return change >= MUCH_WORSE ? [{ metric, change, from, to }] : [];
  }).sort((a, b) => b.change - a.change);
};

// What the search tells people, and what they could do next, most important first:
// [{kind, intent, ...details}]. OptimizationReport.jsx writes the sentences.
export const insights = (summary, space) => {
  const found = [];
  const { status: s, completed, best, since_improvement, last, budget, expected_gain, pareto, last_improvement } = summary;
  const finished = s === 'done' || s === 'stopped_early';
  const running = s === 'running';

  if (summary.failed.length > 0)
    found.push({ kind: 'failed', intent: 'warning', iterations: summary.failed, failures: summary.failures });
  if (s === 'failed')
    return found;
  if (!best) return found;
  if (summary.not_noisy) found.push({ kind: 'not_noisy', intent: 'none', running });

  if (!best.feasible) found.push({ kind: 'over_limits', intent: 'warning', violations: best.violations, running });
  else if (best.baseline && completed > 1 && !pareto) found.push({ kind: 'nothing_better', intent: 'none', tried: completed - 1, running });

  // Where the search stands. With few evaluations, it's too early to say.
  const stands = { since: since_improvement, best: last_improvement, last, budget, pareto, expected_gain };
  if (summary.exhausted) found.push({ kind: 'exhausted', intent: 'success', ...stands });
  // (searches of previous versions can't go on)
  else if (completed >= 6 && summary.relative) {
    const late = since_improvement !== null && since_improvement <= Math.max(1, Math.floor(0.2 * last));
    const flat = since_improvement !== null && since_improvement >= Math.max(8, Math.ceil(0.35 * last));
    // the model's answer when it has one, else when it last got better
    const enough = expected_gain === null ? flat : expected_gain < Math.max(CONVERGED_SHARE * Math.max(0, -summary.expected), CONVERGED_GAIN);
    const more = !enough && (expected_gain === null ? late : expected_gain >= WORTH_IT);
    if (s === 'stopped_early') found.push({ kind: 'stopped_early', intent: 'success', ...stands });
    else if (more) found.push({ kind: 'still_improving', intent: 'primary', ...stands, running });
    else if (enough) found.push({ kind: 'converged', intent: 'success', ...stands, running });
    else if (finished) found.push({ kind: 'slowing', intent: 'none', ...stands });
  }

  // A best value at the edge of its range: the best may be outside of it. In Pareto mode there is no single best value.
  const importances = summary.importances;
  for (const dimension of pareto || best.baseline ? [] : space) {
    const p = position(dimension, best.params[dimension.name]);
    if (p === null || dimension.inferred) continue;
    if (importances && (importances[dimension.name] ?? 0) < 0.1) continue;
    const side = p <= 0.05 ? 'low' : p >= 0.95 ? 'high' : null;
    // (0 is usually the end of what makes sense: a strength, a count)
    if (side && dimension[side] !== 0) found.push({ kind: 'edge', intent: 'warning', name: dimension.name, side, value: best.params[dimension.name], dimension });
  }

  // Parameters that barely matter: fixing them makes the next search faster. Not while it runs: they could still matter.
  if (!running && importances && Object.keys(importances).length >= 2 && completed >= 10) {
    const weak = Object.entries(importances).filter(([, v]) => v < 0.05).map(([name]) => name);
    if (weak.length > 0 && weak.length < Object.keys(importances).length)
      found.push({ kind: 'unimportant', intent: 'none', names: weak });
  }

  if (running && summary.startup && completed < summary.startup)
    found.push({ kind: 'exploring', intent: 'none', startup: summary.startup, completed });
  return found;
};


// ---- the next search, from this one: what changes in its configuration, for from_batch() in optimize_config.js

const tidy = v => Number(v.toPrecision(4));
// A parameter's own fields: from its entry, else from the pattern that took it
const with_range = (config, dimension, low, high) => {
  const given = config.search_space[dimension.name];
  const { around: _around, min: _min, max: _max, ...fields } = is_object(given) ? given : { ...(dimension.log ? { log: true } : {}), ...(dimension.step ? { step: dimension.step } : {}) };
  const integer = dimension.type === 'integer';
  const as = (v, round) => integer ? round(v) : tidy(v);
  return { ...fields, type: integer ? 'Integer' : 'Real', min: as(low, Math.floor), max: as(high, Math.ceil) };
};
const scales = ({ log, low }) => log && low > 0 ? [Math.log, Math.exp] : [v => v, v => v];

/** Where the range goes when its best value is at an edge: half as wide again on that side, and not past 0 */
export const widened = (dimension, side) => {
  const [to, from] = scales(dimension);
  const low = to(dimension.low), high = to(dimension.high), more = (high - low) / 2;
  const range = side === 'low' ? [from(low - more), dimension.high] : [dimension.low, from(high + more)];
  if (dimension.low >= 0 && range[0] < 0) range[0] = 0;
  return dimension.type === 'integer' ? [Math.floor(range[0]), Math.ceil(range[1])] : range.map(tidy);
};
export const widen = (dimension, side) => config => {
  const [low, high] = widened(dimension, side);
  return { ...config, search_space: { ...config.search_space, [dimension.name]: with_range(config, dimension, low, high) } };
};

/** Half the range, around the best values. Curves and choices stay as they are: a search doesn't learn from curves of another shape. */
export const narrow = (space, best) => config => {
  const search_space = { ...config.search_space };
  for (const d of space) {
    const value = best.params[d.name] ?? d.value;
    if (!['integer', 'real'].includes(d.type) || !is_number(value)) continue;
    if (d.type === 'integer' && d.high - d.low < 6) continue;
    const [to, from] = scales(d);
    const reach = (to(d.high) - to(d.low)) / 4;
    const low = Math.max(d.low, from(to(value) - reach)), high = Math.min(d.high, from(to(value) + reach));
    if (low < high) search_space[d.name] = with_range(config, d, low, high);
  }
  return { ...config, search_space };
};

/** Parameters that leave the search: they keep their current value, or the best one when nobody knows what it is now */
export const fix = (names, space, summary) => config => {
  const search_space = { ...config.search_space }, preset_params = { ...config.preset_params };
  for (const name of names) {
    // (one of `denoise.*`: left out of it)
    if (name in search_space) delete search_space[name];
    if (Object.keys(search_space).some(key => key.includes('*'))) search_space[name] = false;
    const dimension = space.find(d => d.name === name);
    const best = summary.best?.params[name];
    if (dimension && (current_value(dimension, summary) ?? null) === null && best !== undefined) {
      delete search_space[name];
      preset_params[name] = best;
    }
  }
  return { ...config, search_space, ...(Object.keys(preset_params).length ? { preset_params } : {}) };
};


/** A number for each value of a parameter, to place evaluations on an axis: for curves, how far from the current one (or from the best), in % */
export const as_number = (dimension, value, compared_to) => {
  if (dimension.type !== 'curve') return value;
  const change = mean_change(value, dimension.curve?.value ?? dimension.value ?? compared_to);
  return change === null ? undefined : Number((change * 100).toPrecision(4));
};

// The metrics' definitions, with which way is better for those of the objective as qa optimize used it: the objective's
// `goal`, else what the code that computes them or the metrics file declared
export const objective_definitions = (available_metrics, data) => {
  const goals = Object.entries(data?.optimization_config?.objective ?? {}).filter(([, o]) => o?.goal === 'max' || o?.goal === 'min');
  if (goals.length === 0) return available_metrics;
  return {
    ...available_metrics,
    ...Object.fromEntries(goals.map(([m, o]) => [m, {
      ...(available_metrics?.[m] ?? { key: m, label: m, short_label: m, scale: 1, suffix: '' }),
      smaller_is_better: o.goal === 'min',
    }])),
  };
};

// Each metric's best value over the evaluations, and where: {metric: {value, iteration}}
export const metric_bests = (evaluations, metrics, available_metrics) => Object.fromEntries(metrics.map(m => {
  const higher = available_metrics?.[m]?.smaller_is_better === false;
  let best = null;
  for (const e of evaluations)
    if (!e.failed && is_number(e.metrics[m]) && (best === null || (higher ? e.metrics[m] > best.value : e.metrics[m] < best.value)))
      best = { value: e.metrics[m], iteration: e.iteration };
  return [m, best];
}));

// The best parameters as preset_params for another tuning, or as `qa --tuning`
const python = v => v === null || v === undefined ? 'None' : v === true ? 'True' : v === false ? 'False'
  : Array.isArray(v) ? `[${v.map(python).join(', ')}]` : is_object(v) ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${python(x)}`).join(', ')}}` : JSON.stringify(v);
/** A Python dict, for people's scripts */
export const as_python = params => `{\n${Object.entries(params).map(([k, v]) => `  ${JSON.stringify(k)}: ${python(v)},\n`).join('')}}`;
export const as_json = params => JSON.stringify(params, null, 2);
export const as_yaml = params => Object.entries(params)
  .map(([k, v]) => `  ${/^[\w.|-]+$/.test(k) ? k : JSON.stringify(k)}: ${typeof v === 'string' && /^[\w.+-]+$/.test(v) && !/^(true|false|null|yes|no|on|off|[-+]?[\d.]+(e[-+]?\d+)?)$/i.test(v) ? v : JSON.stringify(v)}`)
  .join('\n');

// The Pareto front's iterations, from the batch's data
export const pareto_iterations = data => new Set((data?.pareto_front ?? []).map(p => p.iteration));
