/**
 * What the web app understands of an automated tuning. The batches come from webapp/e2e/fixtures/make_tuning.py,
 * which runs qa optimize's engine: they are what the API returns.
 * Run with: cd webapp && npm test -- optimization
 */
import batches from '../../../../e2e/fixtures/tuning.json';
import {
  iterations, search_space, position, summarize, insights, as_yaml, as_python, metric_bests, pareto_iterations, change_text, current_value, also_worse,
  widened, widen, narrow, fix, as_number,
} from '../optimization';
import { check, from_batch, parse } from '../optimize_config';

const analyze = label => {
  const batch = batches[label];
  const evaluations = iterations(batch.outputs);
  const space = search_space(batch.data, evaluations);
  const summary = summarize(batch.data, evaluations);
  return { batch, evaluations, space, summary, found: insights(summary, space) };
};
const kinds = found => found.map(i => i.kind);

describe('iterations', () => {
  it("keeps the evaluations, sorted, and says which failed", () => {
    const { evaluations } = analyze('tune-int8');
    expect(evaluations).toHaveLength(40);
    expect(evaluations.map(e => e.iteration)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    // the best iteration's runs, moved into the batch, are not evaluations
    expect(evaluations.every(e => e.id.includes('-eval'))).toBe(true);
    const failed = evaluations.filter(e => e.failed);
    expect(failed.map(e => e.iteration)).toEqual([13]);
    expect(failed[0].objective).toBeNull();
  });
});

describe('search_space', () => {
  it("is the batch's when qa optimize sent it", () => {
    const { space } = analyze('tune-int8');
    expect(space.map(d => d.name)).toEqual(['quant_percentile', 'quant_keep_fp32', 'score_threshold', 'nms_iou']);
    expect(space[0]).toMatchObject({ name: 'quant_percentile', type: 'categorical', choices: [99.9, 99.99, 99.999], value: 99.9 });
  });

  it('is inferred for tunings from before December 2026', () => {
    const evaluations = [
      { params: { x: 0.2, mode: 'a', fixed: 1 } },
      { params: { x: 0.8, mode: 'b', fixed: 1 } },
    ];
    expect(search_space({}, evaluations)).toEqual([
      { name: 'x', type: 'real', low: 0.2, high: 0.8, log: false, inferred: true },
      { name: 'mode', type: 'categorical', choices: ['a', 'b'], inferred: true },
    ]);
  });
});

describe('position', () => {
  it('is linear, or logarithmic for log parameters', () => {
    expect(position({ type: 'real', low: 0, high: 10 }, 5)).toBe(0.5);
    expect(position({ type: 'real', low: 1, high: 100, log: true }, 10)).toBeCloseTo(0.5);
    expect(position({ type: 'categorical', choices: [1] }, 1)).toBeNull();
  });
});

describe('summarize', () => {
  it('finds the best evaluation, and when the search last improved', () => {
    const { summary, evaluations } = analyze('tune-int8');
    const best = evaluations.filter(e => !e.failed).reduce((a, b) => (b.objective < a.objective ? b : a));
    expect(summary.best.iteration).toBe(best.iteration);
    expect(summary.last_improvement).toBe(best.iteration);
    expect(summary.since_improvement).toBe(40 - best.iteration);
    expect(summary.status).toBe('done');
    expect(summary.budget).toBe(40);
    expect(summary.completed).toBe(39);
    expect(summary.failed).toEqual([13]);
    // next to the current values, that the first evaluation runs
    expect(summary.relative).toBe(true);
    expect(summary.baseline.iteration).toBe(1);
    expect(summary.gain).toBe(-best.objective);
    expect(summary.sampler).toBe('gp');
  });

  it('never takes an evaluation over the limits for the best, when others are within', () => {
    const { summary, evaluations } = analyze('tune-tone');
    expect(summary.over_limits).toBeGreaterThan(0);
    expect(summary.best.feasible).toBe(true);
    expect(summary.best.iteration).toBe(batches['tune-tone'].data.best_iter);
    // none is: the closest to them, however good the others
    const over = evaluations.map(e => ({ ...e, feasible: false, violations: { latency_ms: e.iteration === 7 ? 0.5 : 4 } }));
    expect(summarize(batches['tune-tone'].data, over).best.iteration).toBe(7);
    expect(kinds(insights(summarize(batches['tune-tone'].data, over), []))[0]).toBe('over_limits');
  });

  it("reads the scores again when the search went on with other limits", () => {
    const { data, outputs } = batches['tune-tone'];
    const found = iterations(outputs, { [data.best_iter]: { objective: -0.9, feasible: false, violations: { latency_ms: 3 } } });
    expect(found.find(e => e.iteration === data.best_iter)).toMatchObject({ objective: -0.9, feasible: false });
    expect(summarize(data, found).best.iteration).not.toBe(data.best_iter);
  });

  it("a script's search: only its evaluations, not all its runs", () => {
    const { summary, evaluations } = analyze('tune-script');
    expect(evaluations).toHaveLength(12);
    expect(summary.sdk).toBe(true);
  });

  it('believes the search when metrics are noisy: the best measure may only be the luckiest', () => {
    const e = (iteration, objective, repeats) => ({ output_type: 'optim_iteration', metrics: { iteration, objective }, data: { tuning: { baseline: iteration === 1, repeats } } });
    const evaluations = iterations({ a: e(1, 0), b: e(2, -0.2), c: e(3, -0.12), d: e(4, 0.1), e: e(5, -0.1, 3) });
    const data = { optimization_config: { reference: { loss: 1 } } };
    expect(summarize(data, evaluations)).toMatchObject({ best: { iteration: 2 }, expected: -0.2, gain: 0.2, confirmed: null, not_noisy: false });
    const summary = summarize({ ...data, optimization_noise: { identical: false, best: { iteration: 5, measured: -0.1, expected: -0.11, evaluations: [3, 5] } } }, evaluations);
    expect(summary).toMatchObject({ best: { iteration: 5, repeats: 3 }, gain: 0.11, last_improvement: 3, since_improvement: 2, confirmed: { measured: -0.1, times: 2 } });
    const same = summarize({ ...data, optimization_noise: { identical: true } }, evaluations);
    expect(same).toMatchObject({ best: { iteration: 2 }, not_noisy: true });
    expect(kinds(insights(same, []))).toContain('not_noisy');
  });

  it('in Pareto mode, improves when the front changes', () => {
    const { summary, batch } = analyze('tune-int8-tradeoffs');
    expect(summary.pareto).toBe(true);
    const front = batch.data.pareto_front.map(p => p.iteration);
    expect(summary.front).toEqual(front);
    expect(summary.last_improvement).toBe(Math.max(...front));
  });

  it("can't tell the status of tunings of before, unless they used their budget", () => {
    expect(summarize({ iterations: 10 }, []).status).toBeNull();
    const evaluations = Array.from({ length: 10 }, (_, i) => ({ iteration: i + 1, objective: 1, failed: false, feasible: true, violations: {}, params: {}, metrics: {} }));
    expect(summarize({ iterations: 10 }, evaluations).status).toBe('done');
  });
});

describe('insights', () => {
  it('a finished search: failures, a verdict, a best value at the edge, parameters that barely matter', () => {
    const { found, summary } = analyze('tune-int8');
    expect(kinds(found)[0]).toBe('failed');
    expect(found[0].iterations).toEqual([13]);
    expect(kinds(found)).toContain('unimportant');
    // one verdict on where the search stands
    expect(kinds(found).filter(k => ['still_improving', 'converged', 'slowing', 'stopped_early'].includes(k))).toHaveLength(1);
    // its best score_threshold is at the bottom of the range
    const edge = found.find(i => i.kind === 'edge' && i.name === 'score_threshold');
    expect(edge.side).toBe('low');
    expect(position(edge.dimension, summary.best.params[edge.name])).toBeLessThanOrEqual(0.05);
  });

  it('a running search: no advice to change it yet', () => {
    const { found } = analyze('tune-int8-running');
    expect(kinds(found)).not.toContain('unimportant');
    expect(kinds(found)).not.toContain('slowing');
  });

  it('Pareto mode: no single best value at the edge of its range', () => {
    const { found } = analyze('tune-int8-tradeoffs');
    expect(kinds(found)).not.toContain('edge');
  });

  const run = (objectives, data = {}) => {
    const evaluations = objectives.map((objective, i) => ({ iteration: i + 1, objective, failed: false, feasible: true, violations: {}, params: { x: 0.5 }, metrics: {} }));
    const space = [{ name: 'x', type: 'real', low: 0, high: 1, log: false }];
    return kinds(insights(summarize({ iterations: objectives.length, optimization_status: 'done', optimization_config: { reference: { loss: 1 } }, ...data }, evaluations), space));
  };

  it('says when the search is still improving at the end', () => {
    expect(run([5, 4, 4.5, 4.2, 3, 3.5, 3.1, 2.9, 2.5, 2])).toContain('still_improving');
  });

  it('says when it converged', () => {
    expect(run([5, 1, ...Array(18).fill(2)])).toContain('converged');
  });

  it('says when it stopped early', () => {
    expect(run([5, 1, ...Array(10).fill(2)], { optimization_status: 'stopped_early' })).toContain('stopped_early');
  });

  it("believes the search's model when it says what the next evaluation may win", () => {
    const flat = [0, -0.1, ...Array(18).fill(0.2)], late = [0, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, -0.1];
    expect(run(flat, { optimization_model: { expected_gain: 0.04 } })).toContain('still_improving');
    expect(run(late, { optimization_model: { expected_gain: 0.0001 } })).toContain('converged');
    // less than 1% of what was won: 40% won, 0.3% to win. Of 10%, it isn't
    expect(run([0, -0.4, ...Array(18).fill(0.2)], { optimization_model: { expected_gain: 0.003 } })).toContain('converged');
    expect(run(late, { optimization_model: { expected_gain: 0.003 } })).toContain('slowing');
  });

  it('says when nothing beat the current values', () => {
    const { data } = batches['tune-tone'];
    const evaluations = iterations(batches['tune-tone'].outputs).map(e => ({ ...e, objective: e.baseline ? 0 : 0.1 }));
    expect(kinds(insights(summarize(data, evaluations), search_space(data, evaluations)))).toContain('nothing_better');
  });

  it("doesn't suggest to continue the searches of previous versions", () => {
    expect(run([5, 4, 4.5, 4.2, 3, 3.5, 3.1, 2.9, 2.5, 2], { optimization_config: {} })).toEqual([]);
  });

  it('waits for a few evaluations before judging', () => {
    expect(run([3, 2, 1])).toEqual([]);
  });

  it('flags a best value at the edge, for parameters that matter', () => {
    const evaluations = Array.from({ length: 10 }, (_, i) => ({ iteration: i + 1, objective: i === 4 ? 0 : 1, failed: false, feasible: true, violations: {}, params: { x: i === 4 ? 0.99 : 0.5, y: 0.5 }, metrics: {} }));
    const space = [{ name: 'x', type: 'real', low: 0, high: 1 }, { name: 'y', type: 'real', low: 0, high: 1 }];
    const summary = summarize({ iterations: 10, optimization_status: 'done', importances: { x: 0.9, y: 0.1 } }, evaluations);
    const found = insights(summary, space);
    expect(found.filter(i => i.kind === 'edge').map(i => [i.name, i.side])).toEqual([['x', 'high']]);
    // when it barely matters, its edge isn't worth a warning
    const unimportant = insights({ ...summary, importances: { x: 0.02, y: 0.98 } }, space);
    expect(unimportant.filter(i => i.kind === 'edge')).toEqual([]);
  });
});

describe('the metrics nobody asked about', () => {
  it('are said when they got much worse, if which way is better is declared', () => {
    const { summary } = analyze('tune-tone');
    const sharpness = { sharpness: { smaller_is_better: false } };
    expect(also_worse(summary, sharpness, ['tone_error', 'noise', 'latency_ms'])).toEqual([
      { metric: 'sharpness', change: expect.closeTo((summary.baseline.metrics.sharpness - summary.best.metrics.sharpness) / summary.baseline.metrics.sharpness), from: summary.baseline.metrics.sharpness, to: summary.best.metrics.sharpness },
    ]);
    expect(also_worse(summary, { sharpness: { smaller_is_better: false, direction_guessed: true } })).toEqual([]);
    expect(also_worse(summary, { sharpness: {} })).toEqual([]);
  });
});

describe('words', () => {
  it('says scores as shares of the current values', () => {
    expect([-0.0421, 0.12, 0, -0.000001, -0.0012, null, 12.5].map(change_text)).toEqual(['4.21% better', '12% worse', 'the same', 'the same', '0.12% better', '—', '1,250% worse']);
  });
  it('places curves by how far they are from the current one', () => {
    const curve = { type: 'curve', curve: { value: [1, 2, 4] } };
    expect(as_number(curve, [1.1, 2.2, 4.4])).toBeCloseTo(10);
    expect(as_number(curve, [1, 2, 4])).toBe(0);
    expect(as_number({ type: 'real' }, 3)).toBe(3);
  });
});

describe('the next search, in one click', () => {
  const next = (label, change) => {
    const { config, decimals } = parse(from_batch(batches[label], { change }));
    // whatever the button, the form can start it
    expect(check(config, { decimals })).toEqual([]);
    return config;
  };
  it('widens a range on the side of its best value, and not past 0', () => {
    const real = { name: 'x', type: 'real', low: 0.2, high: 0.4 };
    expect(widened(real, 'high')).toEqual([0.2, 0.5]);
    expect(widened({ ...real, low: 0.05 }, 'low')).toEqual([0, 0.4]);
    expect(widened({ type: 'integer', low: 1, high: 6 }, 'high')).toEqual([1, 9]);
    expect(widened({ type: 'real', low: 0.01, high: 1, log: true }, 'high')).toEqual([0.01, 10]);
    const { space } = analyze('tune-int8');
    const threshold = space.find(d => d.name === 'score_threshold');
    expect(next('tune-int8', widen(threshold, 'low')).search_space.score_threshold).toMatchObject({ min: 0.075, max: 0.45, value: 0.35 });
  });
  it('narrows the ranges around the best values, and leaves curves and choices', () => {
    const { space, summary } = analyze('tune-tone');
    const before = batches['tune-tone'].data.optimization_config.config.search_space;
    const after = next('tune-tone', narrow(space, summary.best)).search_space;
    expect(after['color.gamma']).toEqual(before['color.gamma']);
    const { min, max } = after['denoise.strength'];
    expect(max - min).toBeLessThanOrEqual(0.5001);
    const best = summary.best.params['denoise.strength'];
    expect(best >= min && best <= max).toBe(true);
  });
  it('fixes parameters: at their current value, or at the best when nobody knows what it is', () => {
    const { space, summary } = analyze('tune-int8');
    const config = next('tune-int8', fix(['nms_iou'], space, summary));
    expect('nms_iou' in config.search_space).toBe(false);
    expect(config.preset_params).toBeUndefined();
    const unknown = space.map(d => ({ ...d, value: undefined }));
    expect(next('tune-int8', fix(['nms_iou'], unknown, summary)).preset_params).toEqual({ nms_iou: summary.best.params.nms_iou });
    // one that a pattern took
    expect(fix(['a.x'], [{ name: 'a.x', value: 1 }], summary)({ search_space: { 'a.*': null } }).search_space).toEqual({ 'a.*': null, 'a.x': false });
  });
  it("knows the current values", () => {
    const { space, summary } = analyze('tune-tone');
    expect(current_value(space[0], summary)).toBe(0.35);
    expect(current_value(space[3], summary)).toHaveLength(33);
  });
});

describe('copying the best parameters', () => {
  it('writes Python', () => {
    expect(as_python({ a: 1, on: true, none: null, lut: [0, 0.5], name: 'x' })).toBe('{\n  "a": 1,\n  "on": True,\n  "none": None,\n  "lut": [0, 0.5],\n  "name": "x",\n}');
  });

  it('writes YAML that reads back as the same values', () => {
    expect(as_yaml({ a: 1, b: 'none', c: 'yes', d: '1e3', 'my block|x': 0.5, e: 99.999 })).toBe([
      '  a: 1',
      '  b: none',
      '  c: "yes"',
      '  d: "1e3"',
      '  "my block|x": 0.5',
      '  e: 99.999',
    ].join('\n'));
  });
});

describe('metric_bests', () => {
  it("follows each metric's direction", () => {
    const evaluations = [
      { iteration: 1, failed: false, metrics: { ap: 0.2, mb: 9 } },
      { iteration: 2, failed: false, metrics: { ap: 0.3, mb: 12 } },
      { iteration: 3, failed: true, metrics: {} },
    ];
    const bests = metric_bests(evaluations, ['ap', 'mb'], { ap: { smaller_is_better: false }, mb: { smaller_is_better: true } });
    expect(bests).toEqual({ ap: { value: 0.3, iteration: 2 }, mb: { value: 9, iteration: 1 } });
  });
});

describe('pareto_iterations', () => {
  it('reads the front from the batch', () => {
    expect(pareto_iterations({ pareto_front: [{ iteration: 3 }, { iteration: 7 }] })).toEqual(new Set([3, 7]));
    expect(pareto_iterations({})).toEqual(new Set());
  });
});
