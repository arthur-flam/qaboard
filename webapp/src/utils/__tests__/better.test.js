/**
 * Which way a metric is better, on the cases qaboard/best_value.py is tested on too.
 * Run with: cd webapp && npx vitest run src/utils/__tests__/better.test.js
 */
import fixture from '../../../../tests/fixtures/metrics/best-value.json';
import { best_of, direction_words, improvement, meets_target, target_words, verdict } from '../better';
import { change_direction, diff_cell, pass_rate } from '../compare';
import { metric_change, misses_target } from '../../selectors/attention';
import { changes } from '../../components/metricsTable/stats';
import { default_sort_order, order_labels, sort_value } from '../../selectors/sorting';
import { metric_cells } from '../../comparison/sides';
import { best_values, first_sort, sort_runs } from '../../runs/table';
import { changeOf } from '../../trends/model';
import { metrics_fill_defaults } from '../../utils';

const info = definition => metrics_fill_defaults({ m: { ...definition } }).m;

describe('metrics whose best value is not an end', () => {
  it.each(fixture.cases)('$name', ({ definition, new: value, ref, verdict: expected, meets }) => {
    const metric = info(definition);
    // what only reads smaller_is_better doesn't take a side
    expect(metric.smaller_is_better).toBeNull();
    const way = expected === 'better' || expected === 'worse' ? expected : null;
    expect(verdict(value, ref, metric)).toBe(way);
    expect(metric_change('m', value, ref, metric).direction).toBe(way);
    expect(change_direction(diff_cell(value, ref), metric, [value, ref])).toBe(expected ?? 'changed');
    expect(Math.sign(improvement(value, ref, metric))).toBe({ better: 1, worse: -1 }[way] ?? 0);
    const { better, worse } = changes([value], [ref], metric);
    expect([better, worse]).toEqual([Number(way === 'better'), Number(way === 'worse')]);
    expect(changeOf({ values: [ref, value], definition: metric }).direction).toBe(expected ?? 'changed');
    expect(pass_rate([value], metric)).toBe(meets === null ? null : Number(meets));
    expect(misses_target(value, metric)).toBe(meets === false);
    expect(metric.target === undefined ? null : meets_target(value, metric)).toBe(meets);
  });

  it('says it in words, and shows changes in the unit', () => {
    const show = value => `${value} mm`;
    expect(target_words(info({ best: 0, target: -2 }), show)).toBe('± 2 mm');
    expect(target_words(info({ best: 1, target: 1.1 }), show)).toBe('1 mm ± 0.1 mm');
    expect(direction_words(info({ best: 0 }), show)).toBe('The closest to 0 mm is best.');
    expect(info({ best: 0 }).change).toBe('absolute');
    expect(info({ best: 0, change: 'relative' }).change).toBe('relative');
    // not a best value
    expect(info({ best: 'zero' }).smaller_is_better).toBe(true);
  });

  it('sorts runs by how far from it they are, and finds the closest', () => {
    const available_metrics = { bias: { ...info({ best: 0, suffix: ' mm' }), key: 'bias' } };
    const run = bias => ({ id: bias, metrics: { bias } });
    expect(sort_value(run(-3), '1', 'bias', {}, undefined, available_metrics)).toBe(3);
    // the worst first
    expect(default_sort_order('bias', available_metrics)).toBe(-1);
    expect(order_labels('bias', available_metrics)).toEqual(['Closest to 0 mm (best) first', 'Furthest from 0 mm (worst) first']);
    const runs = [run(2), run(-3), run(-0.5)];
    expect(best_values(runs, ['bias'], available_metrics)).toEqual({ bias: -0.5 });
    expect(sort_runs(runs, first_sort('metrics.bias', available_metrics), {}, available_metrics).map(r => r.id)).toEqual([-0.5, 2, -3]);
    expect(best_of([4, 9, 5.5], { best: 5 })).toBe(5.5);
    const cells = metric_cells([{ output: run(-1), is_base: true }, { output: run(1) }, { output: run(3) }], available_metrics.bias);
    // as good on both sides
    expect(cells.map(c => [c.is_best, c.change])).toEqual([[true, undefined], [true, 'changed'], [false, 'worse']]);
  });
});
