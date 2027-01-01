/**
 * The guided form's logic: editing the YAML in place, what to recommend, where a configuration comes from. What's wrong with one, with
 * the messages of `qa optimize`: tuning_config.test.js.
 * Run with: cd webapp && npm test -- optimize_config
 */
import batches from '../../../../e2e/fixtures/tuning.json';
import {
  template, parse, set, setParameter, changeParameter, addParameters, removeParameter, renameParameter, expandPattern, change_type, objectiveMetrics,
  setObjectiveMetric, renameObjectiveMetric, setConstraint, constraint_rows, metric_direction, check, from_batch, is_readable, continuation, measured_now,
  known_parameters, suggested_parameters, objective_goal, metrics_to_choose, from_space, grid_to_space, planned_evaluations,
} from '../optimize_config';
import { read_space, suggest_log } from '../search_space';

const metrics = {
  default_metric: 'map',
  available_metrics: {
    map: { label: 'mAP', smaller_is_better: false },
    model_mb: { label: 'Model size' },
    latency: { label: 'Latency', smaller_is_better: null },
  },
};

const CONFIG = `# my tuning
evaluations: 20 # enough?
objective:
  map:
    weight: 1
search_space:
  # what we tune
  threshold: {min: 0.1, max: 0.9}
`;
const space_of = text => parse(text).config.search_space;

describe('editing the YAML', () => {
  it('keeps comments', () => {
    let text = set(CONFIG, ['evaluations'], 40);
    text = changeParameter(text, 'threshold', { min: 0.2 });
    text = addParameters(text, { mode: { categories: ['fast', 'slow'] } });
    for (const kept of ['# my tuning', 'evaluations: 40 # enough?', '# what we tune']) expect(text).toContain(kept);
    expect(space_of(text)).toEqual({ threshold: { min: 0.2, max: 0.9 }, mode: { categories: ['fast', 'slow'] } });
  });

  it('adds parameters to the empty template, a line each', () => {
    const text = addParameters(template(metrics), { n: { type: 'Integer', min: 1, max: 10 }, 'denoise.strength': null });
    expect(text).toMatch(/search_space:\n {2}n: .*\n {2}denoise.strength:/);
    // nothing to say of one the project describes
    expect(space_of(text)).toEqual({ n: { type: 'Integer', min: 1, max: 10 }, 'denoise.strength': null });
  });

  it('never writes over another parameter', () => {
    expect(space_of(addParameters(CONFIG, { threshold: { min: 5, max: 6 } }))).toEqual({ threshold: { min: 0.1, max: 0.9 } });
    const two = addParameters(CONFIG, { other: { min: 0, max: 1 } });
    expect(space_of(renameParameter(two, 'other', 'threshold'))).toEqual(space_of(two));
    expect(Object.keys(space_of(renameParameter(two, 'threshold', 'renamed')))).toEqual(['renamed', 'other']);
  });

  it('removes parameters, sets and deletes settings', () => {
    let text = removeParameter(CONFIG, 'threshold');
    expect(space_of(text)).toEqual({});
    text = set(text, ['early_stopping', 'patience'], 15);
    expect(parse(text).config.early_stopping).toEqual({ patience: 15 });
    text = set(text, ['early_stopping', 'patience'], undefined);
    expect('early_stopping' in parse(text).config).toBe(false);
  });

  it('gives a row to each parameter of a pattern, with its settings', () => {
    const row = { name: 'denoise.*', given: { around: 0.5 }, parameters: [{ name: 'denoise.strength' }, { name: 'denoise.radius' }] };
    expect(space_of(expandPattern(setParameter(CONFIG, 'denoise.*', { around: 0.5 }), row))).toEqual({
      threshold: { min: 0.1, max: 0.9 }, 'denoise.strength': { around: 0.5 }, 'denoise.radius': { around: 0.5 },
    });
  });

  it('edits the metrics of the objective', () => {
    let text = setObjectiveMetric(CONFIG, 'model_mb', { goal: 'min', weight: 0.5 });
    expect(objectiveMetrics(parse(text).config)).toEqual(['map', 'model_mb']);
    expect(parse(text).config.objective.model_mb).toEqual({ goal: 'min', weight: 0.5 });
    // the goal alone is written short
    text = setObjectiveMetric(text, 'map', { goal: 'max', weight: 1, over: 'mean' });
    expect(text).toContain('  map: max\n');
    // another metric in the same row takes its own goal, and keeps the weight
    text = renameObjectiveMetric(text, 'model_mb', 'latency', 'min');
    expect(parse(text).config.objective).toEqual({ map: 'max', latency: { goal: 'min', weight: 0.5 } });
    text = renameObjectiveMetric(text, 'map', 'psnr', null);
    expect(parse(text).config.objective.psnr).toBeNull();
  });

  it('edits the limits', () => {
    let text = setConstraint(CONFIG, 'latency', { side: 'max', limit: 20, over: 'worst' });
    expect(parse(text).config.constraints).toEqual({ latency: { max: 20 } });
    text = setConstraint(text, 'psnr', { side: 'min', limit: 30, over: 'mean' });
    expect(constraint_rows(parse(text).config).map(({ metric, side, limit, over }) => [metric, side, limit, over])).toEqual([['latency', 'max', 20, 'worst'], ['psnr', 'min', 30, 'mean']]);
    text = set(set(text, ['constraints', 'latency'], undefined), ['constraints', 'psnr'], undefined);
    expect('constraints' in parse(text).config).toBe(false);
  });

  it("doesn't touch YAML it can't parse", () => {
    expect(set('a: [', ['evaluations'], 3)).toBe('a: [');
    expect(parse('a: [').errors.length).toBeGreaterThan(0);
  });

  it("writes numbers that YAML 1.1, what Python reads, takes for numbers", () => {
    const text = addParameters(CONFIG, { lr: { min: 1e-7, max: 0.1, log: true } });
    expect(text).toContain('1.0e-7');
    expect(space_of(text).lr.min).toBe(1e-7);
  });

  it("keeps what makes sense when a parameter's type changes", () => {
    const row = given => read_space({ search_space: { n: given } })[0];
    expect(change_type(row({ min: 1.4, max: 9.6 }), 'Integer')).toEqual({ type: 'Integer', min: 1, max: 10 });
    expect(change_type(row({ min: 0, max: 1 }), 'Categorical')).toEqual({ categories: [] });
    expect(change_type(row({ min: 0, max: 1 }), 'Bool')).toEqual({ type: 'Bool' });
  });
});

describe('recommendations', () => {
  const planned = search_space => planned_evaluations({ search_space });
  it('as many evaluations as there is to search, the current values included', () => {
    expect(planned({ x: { type: 'Real', min: 0, max: 1 } })).toBe(20);
    expect(planned({ x: { type: 'Real', min: 0, max: 1 }, y: { type: 'Real', min: 0, max: 1 }, n: { min: 1.5, max: 9 } })).toBe(30);
    // choices need more, a curve counts for its points
    expect(planned({ x: { type: 'Real', min: 0, max: 1 }, mode: { categories: ['a', 'b', 'c', 'd', 'e', 'f'] } })).toBe(31);
    expect(planned({ lut: { type: 'Curve', value: [0, 0.5, 1.5, 2, 3], points: 3 } })).toBe(30);
    // not more than there are combinations
    expect(planned({ on: { type: 'Bool' } })).toBeLessThanOrEqual(3);
    expect(planned({})).toBeNull();
    expect(planned_evaluations({ evaluations: 7, search_space: {} })).toBe(7);
  });

  it('log scale for ranges over orders of magnitude', () => {
    const suggests = fields => suggest_log(read_space({ search_space: { x: fields } })[0]);
    expect(suggests({ min: 1e-5, max: 0.1 })).toBe(true);
    expect(suggests({ min: 0, max: 1000 })).toBe(false);
    expect(suggests({ min: 1e-5, max: 0.1, log: true })).toBe(false);
  });

  it("knows the metrics' directions like qa optimize", () => {
    expect(['map', 'model_mb', 'latency', 'psnr'].map(m => metric_direction(m, metrics))).toEqual(['higher', 'lower', 'none', 'undeclared']);
  });

  it("says what the CI's runs measure today", () => {
    const commit = { batches: { default: { outputs: { 1: { metrics: { map: 0.2 } }, 2: { metrics: { map: 0.4 } }, 3: { metrics: { map: 9 }, is_failed: true } } } } };
    expect(measured_now(commit)).toEqual({ map: { n: 2, mean: expect.closeTo(0.3), min: 0.2, max: 0.4 } });
  });
});

describe('check', () => {
  it('accepts a valid configuration', () => {
    expect(check(parse(CONFIG).config, { metrics })).toEqual([]);
  });

  it("links to this server's docs when the format changed", () => {
    const old = { evaluations: 5, objective: { map: {} }, search_space: [{ Real: { name: 'x', low: 0, high: 1 } }] };
    expect(check(old, { docs_root: 'https://docs.example.com/' }).at(-1).message).toContain('see https://docs.example.com/docs/auto-optimization');
    // a relative docs_root, from this page's address
    expect(check(old, { docs_root: '/' }).at(-1).message).toContain(`see ${window.location.origin}/docs/auto-optimization`);
    expect(template(metrics, 'https://docs.example.com/')).toContain('# Settings: https://docs.example.com/docs/auto-optimization');
  });

  it("needs to know which way is better for each metric of the objective", () => {
    const config = { objective: { psnr: {}, latency: {}, map: {} }, search_space: { x: { min: 0, max: 1 } } };
    // map says it where it's computed (or in the metrics file); psnr nowhere, and latency has no better direction
    const errors = check(config, { metrics });
    expect(errors.map(e => e.path)).toEqual([['objective', 'psnr'], ['objective', 'latency']]);
    expect(check({ ...config, objective: { psnr: 'max', latency: { target: 20 }, map: {} } }, { metrics })).toEqual([]);
    // without the metrics' definitions, it can't tell
    expect(check(config)).toEqual([]);
  });

  it('points at the parameter', () => {
    expect(check({ objective: { map: {} }, search_space: { x: { min: 0, max: 1 }, c: { categories: ['a'] } } }, { metrics }).map(e => e.path)).toEqual([['search_space', 'c']]);
  });

  it('knows which way is better from the objective, else from the declarations', () => {
    expect(objective_goal({ objective: { map: 'min' } }, 'map', metrics)).toEqual({ goal: 'min', from: 'config' });
    expect(objective_goal({ objective: { map: { goal: 'maximize' } } }, 'map', metrics)).toEqual({ goal: 'max', from: 'config' });
    expect(objective_goal({ objective: { map: { target: 3 } } }, 'map', metrics)).toEqual({ goal: 'target', from: 'config' });
    expect(objective_goal({ objective: { map: {} } }, 'map', metrics)).toEqual({ goal: 'max', from: 'declared' });
    expect(objective_goal({ objective: { psnr: {} } }, 'psnr', metrics)).toEqual({ goal: null, from: null });
  });

  it('offers the metrics the runs returned, after the declared ones', () => {
    const commit = { batches: {
      ci: { outputs: { 1: { metrics: { psnr: 30, map: 0.3, is_failed: false } } } },
      tune: { outputs: { 2: { output_type: 'optim_iteration', metrics: { objective: 1, iteration: 1 } } } },
    } };
    const choices = metrics_to_choose(metrics, commit);
    expect(Object.keys(choices)).toEqual(['map', 'model_mb', 'latency', 'psnr']);
    // a direction guessed from its name isn't enough for `qa optimize`: people say it
    expect(choices.psnr).toMatchObject({ label: 'psnr', direction_guessed: true, declared: false });
    expect(metric_direction('psnr', { available_metrics: choices })).toBe('undeclared');
  });
});

describe('from a past tuning', () => {
  it('gives its configuration, with a new budget', () => {
    for (const label of ['tune-int8', 'tune-tone', 'tune-int8-tradeoffs']) {
      const given = batches[label].data.optimization_config.config;
      const { config, decimals } = parse(from_batch(batches[label], { evaluations: 60 }));
      expect(config.evaluations).toBe(60);
      expect(config.objective).toEqual(given.objective);
      expect(config.search_space).toEqual(given.search_space);
      expect(check(config, { decimals })).toEqual([]);
    }
  });

  it("not those of previous versions, nor of scripts", () => {
    expect(from_batch({ data: {} })).toBeNull();
    expect(from_batch(batches['tune-script'])).toBeNull();
    const old = { objective: { loss: {} }, search_space: [{ Real: { name: 'x', low: 0, high: 1 } }] };
    expect(is_readable(old)).toBe(false);
    expect(from_batch({ data: { optimization_config: { config: old } } })).toBeNull();
    expect(continuation({ batches: { t: { data: { optimization: true, optimization_config: { config: old } } } } }, 't', {})).toMatchObject({ previous: true, error: expect.stringContaining('use another batch label') });
  });

  it('continues with more evaluations only', () => {
    expect(continuation({ batches }, 'tune-int8', {}, 40)).toMatchObject({ done: 40, error: expect.stringContaining('set more than 40') });
    expect(continuation({ batches }, 'tune-int8', {}, 60)).toMatchObject({ done: 40, error: null });
    expect(continuation({ batches }, 'new', {}, 60)).toBeNull();
  });
});

describe('known_parameters', () => {
  it("lists the commit's tuning parameters", () => {
    expect(known_parameters({ batches: { a: batches['tune-int8'] } })).toEqual(['nms_iou', 'quant_keep_fp32', 'quant_percentile', 'score_threshold']);
  });
});

describe('suggested_parameters', () => {
  const commit = values => ({ batches: { b: { outputs: Object.fromEntries(values.map((extra_parameters, i) => [i, { extra_parameters }])) } } });
  it('searches the range of the values the runs tried', () => {
    expect(suggested_parameters(commit([{ t: 0.2, k: 3, mode: 'a', on: 0 }, { t: 0.8, k: 7, mode: 'b', on: 1 }]))).toEqual([
      { name: 'k', fields: { type: 'Integer', min: 3, max: 7 }, tried: 2 },
      { name: 'mode', fields: { categories: ['a', 'b'] }, tried: 2 },
      // 0 and 1 are a switch
      { name: 'on', fields: { categories: [0, 1] }, tried: 2 },
      { name: 't', fields: { type: 'Real', min: 0.2, max: 0.8 }, tried: 2 },
    ]);
  });
  it('searches around the one value the runs tried, a curve for a table of numbers, and skips the rest', () => {
    expect(suggested_parameters(commit([{ t: 0.4, k: 5, z: 0, pair: [1, 2], lut: [0, 0.1, 0.4, 1] }]))).toEqual([
      { name: 'k', fields: { type: 'Integer', min: 2, max: 10, value: 5 }, tried: 1 },
      { name: 'lut', fields: { type: 'Curve', value: [0, 0.1, 0.4, 1] }, tried: 1 },
      { name: 't', fields: { type: 'Real', min: 0.2, max: 0.8, value: 0.4 }, tried: 1 },
      { name: 'z', fields: { type: 'Integer', min: 0, max: 10, value: 0 }, tried: 1 },
    ]);
  });
});

describe('grid_to_space', () => {
  it('turns the values of a grid into ranges and choices to search', () => {
    const space = grid_to_space({ threshold: [0.1, 0.2, 0.4], size: [3, 5, 7], lr: [0.001, 0.1, 1], mode: ['a', 'b'], enable: [0, 1], fixed: [8], lut: [[0, 0.5, 0.7, 1], [0, 0.2, 0.3, 1]] });
    expect(space.search_space).toEqual({
      threshold: { type: 'Real', min: 0.1, max: 0.4 },
      size: { type: 'Integer', min: 3, max: 7 },
      lr: { type: 'Real', min: 0.001, max: 1, log: true },
      mode: { categories: ['a', 'b'] },
      enable: { categories: [0, 1] },
      lut: { type: 'Curve', value: [0, 0.5, 0.7, 1] },
    });
    expect(space.preset_params).toEqual({ fixed: 8 });
    const { config, decimals } = parse(from_space(space.search_space, { loss: 'min' }, space.preset_params));
    // it takes the evaluations it needs
    expect('evaluations' in config).toBe(false);
    expect(config.preset_params).toEqual({ fixed: 8 });
    expect(check(config, { decimals })).toEqual([]);
  });

  it("leaves what isn't one grid of values", () => {
    expect(grid_to_space([{ a: [1, 2] }, { a: [3] }])).toBeNull();
    expect(grid_to_space({ fixed: [1] })).toBeNull();
    expect(grid_to_space({})).toBeNull();
  });
});
