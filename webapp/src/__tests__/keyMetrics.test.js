// The metrics shown first. Run with: cd webapp && npx vitest run src/__tests__/keyMetrics.test.js
import fixture from "../../../tests/fixtures/key-metrics.json";
import { chosen_metrics, key_metrics, list_metric_keys } from "../keyMetrics";
import { metrics_fill_defaults } from "../utils";

// like the server's answers once normalized (api/normalize.js)
const filled = metrics => metrics && { ...metrics, available_metrics: metrics_fill_defaults(metrics.available_metrics) };

describe('the cases shared with qaboard/key_metrics.py', () => {
  test.each(fixture.cases.map(c => [c.name, c]))('%s', (_, { metrics, used, expected }) => {
    expect(key_metrics(filled(metrics), { used: used ? new Set(used) : undefined })).toEqual(expected);
  });
});

test('among metrics as important, those that changed most', () => {
  const metrics = filled({ available_metrics: { a: {}, b: {}, goal: { target: 1 }, note: { smaller_is_better: null } } });
  const changes = new Map([['a', 0.1], ['b', 0.5], ['note', 2], ['x', 0], ['y', 1]]);
  expect(key_metrics(metrics, { used: new Set(['a', 'b', 'goal', 'note', 'x', 'y']), changes })).toEqual(['goal', 'b', 'a', 'note', 'y', 'x']);
});

test("lists of commits: all those chosen, else a few, and the project's totals", () => {
  const totals = { tests: { group: 't' }, failed: { group: 't', part_of: 'tests' } };
  const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`m${i}`, {}]));
  expect(list_metric_keys(filled({ main_metrics: Object.keys(many), available_metrics: { ...many, ...totals } }))).toEqual([...Object.keys(many), 'tests', 'failed']);
  expect(list_metric_keys(filled({ available_metrics: many }))).toHaveLength(6);
  expect(list_metric_keys(filled({ default_metric: 'm8', available_metrics: many }))[0]).toBe('m8');
  expect(list_metric_keys(undefined)).toEqual([]);
  expect(chosen_metrics(filled({ default_metric: 'm8', available_metrics: many }))).toEqual([]);
});
