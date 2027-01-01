/**
 * The Tuning analysis view of an automated tuning. The batches come from webapp/e2e/fixtures/make_tuning.py.
 * Run with: cd webapp && npm test -- OptimizationReport
 */
import { screen, fireEvent, within } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import batches from '../../../../e2e/fixtures/tuning.json';
import TuningAnalysis from '../TuningAnalysis';
import { change_text } from '../optimization';
import { parse } from '../optimize_config';
import { history } from '../../../routing/router';
import { renderWithProviders } from '../../../test-utils';
import { usePrefsStore } from '../../../stores/prefs';

const plots = [];
vi.mock('../../Plot', () => ({ default: ({ data, layout }) => { plots.push({ data, layout }); return <div data-testid="plot"/>; } }));
const parallel = [];
vi.mock('../ParallelCoordinatesPlot', () => ({ default: props => { parallel.push(props); return <div data-testid="parallel"/>; } }));

const available_metrics = {
  map: { key: 'map', label: 'mAP', short_label: 'mAP', scale: 1, suffix: '', smaller_is_better: false },
  ap_small: { key: 'ap_small', label: 'AP small objects', short_label: 'AP small', scale: 1, suffix: '', smaller_is_better: false },
  model_mb: { key: 'model_mb', label: 'Model size', short_label: 'size', scale: 1, suffix: ' MB', smaller_is_better: true },
};

// what the commit page's selectors give TuningAnalysis (selectors/batches.js)
const as_page_batch = label => {
  const batch = batches[label];
  const outputs = Object.fromEntries(Object.entries(batch.outputs).map(([id, o]) => [id, { ...o, params: o.extra_parameters }]));
  const iterations = Object.values(outputs).filter(o => o.output_type === 'optim_iteration');
  const extra_parameters = {};
  for (const o of iterations)
    for (const [k, v] of Object.entries(o.params)) (extra_parameters[k] ??= new Set()).add(v);
  return {
    ...batch, outputs,
    filtered: { outputs: Object.keys(outputs) },
    extra_parameters,
    sorted_extra_parameters: Object.keys(extra_parameters),
  };
};

const show = (label, { data = {}, metrics = available_metrics, ci_inputs } = {}) => {
  const batch = as_page_batch(label);
  const ci = { label: 'default', outputs: Object.fromEntries((ci_inputs ?? []).map((test_input_path, id) => [id, { id, test_input_path, data: { batch: 'ci' } }])) };
  return renderWithProviders(<HistoryRouter history={history}>
    <TuningAnalysis batch={{ ...batch, data: { ...batch.data, ...data } }} project="kitefin/detector" commit={ci_inputs && { batches: { default: ci } }} commit_id="c0ffee" selected_metrics={['map']} available_metrics={metrics}/>
  </HistoryRouter>);
};

describe('OptimizationReport', () => {
  beforeEach(() => {
    plots.length = 0;
    parallel.length = 0;
    usePrefsStore.setState({ tuning: {} });
    history.replace('/kitefin/detector/commit/c0ffee?selected_views=optimization');
  });

  it("says which of the CI's tests the search didn't try", () => {
    const tried = [...new Set(Object.values(as_page_batch('tune-int8').outputs).filter(o => o.output_type !== 'optim_iteration').map(o => o.test_input_path))];
    expect(tried.length).toBeGreaterThan(0);
    const { unmount } = show('tune-int8', { ci_inputs: tried });
    expect(screen.queryByTestId('insight-untried_tests')).toBeNull();
    unmount();
    show('tune-int8', { ci_inputs: [...tried, 'streets/night.jpg'] });
    expect(screen.getByTestId('insight-untried_tests')).toHaveTextContent('Not tried on 1 test of your CI');
    fireEvent.click(screen.getByTestId('run-best-on-ci'));
    expect(usePrefsStore.getState().tuning['kitefin/detector'].selected_group).toBe('ci');
  });

  it('opens the logs of the evaluations that failed, and of the one that runs', () => {
    const batch = as_page_batch('tune-int8');
    const evaluation = n => ({ label: `tune-int8-eval${n}`, data: { evaluation_of: 'tune-int8', evaluation: n }, outputs: {} });
    const commit = { batches: { 'tune-int8': batch, 'tune-int8-eval13': evaluation(13), 'tune-int8-eval41': evaluation(41) } };
    renderWithProviders(<HistoryRouter history={history}>
      <TuningAnalysis batch={{ ...batch, data: { ...batch.data, optimization_status: 'running' } }} project="kitefin/detector" commit={commit} commit_id="c0ffee" selected_metrics={['map']} available_metrics={available_metrics}/>
    </HistoryRouter>);
    expect(screen.getByTestId('optimization-report')).not.toHaveTextContent(/iteration/i);
    expect(screen.getByRole('button', { name: 'evaluation 41' })).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('insight-failed')).getByRole('button', { name: 'Logs of evaluation 13' }));
    const query = new URLSearchParams(history.location.search);
    expect(query.get('batch')).toBe('tune-int8-eval13');
    expect(history.location.search).toContain('logs');
  });

  it('says how the search went, and what to do next', () => {
    show('tune-int8');
    expect(screen.getByTestId('optimization-status')).toHaveTextContent('Done');
    expect(screen.getByText('40 of 40 evaluations')).toBeInTheDocument();
    expect(within(screen.getByTestId('optimization-insights')).getByText('1 evaluation failed')).toBeInTheDocument();
    expect(screen.getByTestId('insight-unimportant')).toBeInTheDocument();
    // the convergence, and one plot per parameter
    expect(plots.some(p => p.data.some(t => t.name === 'Best so far'))).toBe(true);
    expect(screen.getAllByTestId(/^effect-/)).toHaveLength(4);
  });

  it('shows categories as they were configured', () => {
    show('tune-int8');
    const table = screen.getByTestId('best-parameters');
    expect(within(table).getAllByText('99.999').length).toBeGreaterThan(0);
    expect(within(table).queryByText('100')).toBeNull();
  });

  it('runs the best parameters from Run tests / tuning', () => {
    show('tune-int8');
    fireEvent.click(screen.getByTestId('run-best'));
    const form = usePrefsStore.getState().tuning['kitefin/detector'];
    expect(form.search_type).toBe('grid');
    expect(form.experiment_name).toBe('tune-int8-best');
    const best = batches['tune-int8'].data.best_params;
    // one value each: the table shows a row per parameter
    expect(JSON.parse(form.parameter_search)).toEqual(Object.fromEntries(Object.entries(best).map(([key, value]) => [key, [value]])));
    expect(new URLSearchParams(history.location.search).get('selected_views')).toBe('tuning');
  });

  it('when metrics are noisy, says what to expect of the best values rather than the luckiest measure', () => {
    show('tune-int8', { data: { optimization_noise: { identical: false, best: { iteration: 30, measured: -0.5, expected: -0.42, evaluations: [12, 30] } } } });
    expect(screen.getByTestId('tile-best')).toHaveTextContent('42% better');
    expect(screen.getByTestId('tile-best')).toHaveTextContent(/evaluation 30.*its values ran 2 times/);
  });

  it("says when metrics said to be noisy aren't", () => {
    show('tune-int8', { data: { optimization_noise: { identical: true } } });
    expect(screen.getByTestId('insight-not_noisy')).toHaveTextContent('gave exactly the same metrics');
  });

  it('shows a running search as running', () => {
    show('tune-int8-running');
    expect(screen.getByTestId('optimization-status')).toHaveTextContent('Running');
    expect(screen.getByText('17 of 40 evaluations')).toBeInTheDocument();
    expect(screen.queryByTestId('insight-unimportant')).toBeNull();
  });

  it('in Pareto mode, shows the trade-offs instead of a single best', () => {
    show('tune-int8-tradeoffs');
    const front = batches['tune-int8-tradeoffs'].data.pareto_front;
    expect(within(screen.getByTestId('tile-front')).getByText(String(front.length))).toBeInTheDocument();
    expect(screen.queryByTestId('run-best')).toBeNull();
    expect(within(screen.getByTestId('pareto')).getAllByRole('button', { name: /Run/ })).toHaveLength(front.filter(p => p.iteration !== 1).length);
    // no summed objective
    expect(plots.some(p => p.data.some(t => t.name === 'Best so far'))).toBe(false);
  });

  it("knows which way is better from the objective, without a metrics file", () => {
    show('tune-int8', { metrics: {} });
    const table = screen.getByTestId('objective-metrics');
    expect(within(table).getByText('ap_small').closest('tr')).toHaveTextContent('higher');
    expect(within(table).getByText('model_mb').closest('tr')).toHaveTextContent('lower');
  });

  it('says why the search stopped', () => {
    show('tune-int8-running', { data: {
      optimization_status: 'failed',
      optimization_error: "qa optimize doesn't know whether higher or lower values of psnr are better. Say it in the objective: `psnr: max` (higher is better) or `psnr: min`.",
    } });
    const error = screen.getByTestId('optimization-error');
    expect(error).toHaveTextContent('The search stopped');
    expect(within(error).getByText('psnr: max').tagName).toBe('CODE');
  });

  it('draws every evaluation across the objective, the metrics and the parameters', () => {
    show('tune-int8');
    const { columns, rows, colorBy, marks } = parallel.at(-1);
    expect(columns.map(c => c.key)).toEqual(['objective', 'metric:ap_small', 'metric:map', 'metric:model_mb', 'param:quant_percentile', 'param:quant_keep_fp32', 'param:score_threshold', 'param:nms_iou', 'iteration']);
    expect(columns.find(c => c.key === 'metric:map').better).toBe('higher');
    expect(columns.find(c => c.key === 'param:quant_keep_fp32').type).toBe('category');
    // the failed evaluation has nothing to draw
    expect(rows).toHaveLength(39);
    expect(colorBy).toBe('objective');
    expect(Object.values(marks)).toEqual([{ label: 'Best' }]);
  });

  it('explains the concepts where they show', () => {
    show('tune-int8-tradeoffs');
    fireEvent.click(screen.getByRole('button', { name: /Explain: Best trade-offs/ }));
    expect(screen.getByTestId('learn-pareto')).toHaveTextContent('nothing else beats on both metrics');
    expect(within(screen.getByTestId('learn-pareto')).getByRole('link')).toHaveAttribute('href', expect.stringContaining('wikipedia.org'));
  });

  const best_of = label => batches[label].data;
  const form = () => usePrefsStore.getState().tuning['kitefin/detector'];
  const next_config = () => parse(form().parameter_search_auto).config;

  it('compares everything with the current values', () => {
    show('tune-int8');
    const { best_metrics } = best_of('tune-int8');
    expect(screen.getByTestId('tile-best')).toHaveTextContent('Compared with the current values');
    expect(screen.getByTestId('tile-best')).toHaveTextContent(change_text(best_metrics.objective));
    expect(screen.getByTestId('tile-metric-model_mb')).toHaveTextContent(`+${Number(((best_metrics.model_mb / 6.4 - 1) * 100).toPrecision(3))}%, now 6.4 MB`);
    const threshold = within(screen.getByTestId('best-parameters')).getByText('score_threshold').closest('tr');
    expect(threshold).toHaveTextContent('0.35');
    fireEvent.click(screen.getByText('Show all 40'));
    const first = within(screen.getByTestId('iterations-table')).getByText('current values').closest('tr');
    expect(first).toHaveTextContent('—');
    // its own parameters: what they are now
    expect(first).toHaveTextContent('0.35');
  });

  it("draws the curves rather than print their numbers, and says what's over the limits", () => {
    show('tune-tone');
    expect(screen.getByTestId('curve-color.gamma').querySelectorAll('path, polyline').length).toBeGreaterThan(10);
    expect(screen.queryByTestId('effect-color.gamma')).toBeNull();
    expect(screen.getByTestId('optimization-report').textContent).not.toMatch(/\d+, ?\d+, ?\d+, ?\d+, ?\d+, ?\d+, ?\d+/);
    expect(screen.getByTestId('optimization-limits')).toHaveTextContent('latency_ms under 20 in every run');
    expect(screen.getByTestId('tile-metric-latency_ms')).toHaveTextContent('under 20 in every run');
    fireEvent.click(screen.getByText('Show all 30'));
    expect(within(screen.getByTestId('iterations-table')).getAllByText('over a limit').length).toBeGreaterThan(0);
    // a number per curve, to place evaluations
    const { columns, rows } = parallel.at(-1);
    expect(columns.find(c => c.key === 'param:color.gamma')).toMatchObject({ type: 'number', suffix: '%' });
    expect(rows.every(r => typeof r.values['param:color.gamma'] === 'number')).toBe(true);
  });

  it('warns about the metrics nobody asked about, and limits them in one click', () => {
    show('tune-tone', { metrics: { sharpness: { label: 'Sharpness', scale: 1, suffix: '', smaller_is_better: false } } });
    expect(screen.getByTestId('insight-also_worse')).toHaveTextContent(/Sharpness is .*% worse/);
    fireEvent.click(screen.getByTestId('do-also_worse'));
    expect(next_config().constraints).toEqual({ latency_ms: { max: 20 }, sharpness: { min: expect.any(Number), over: 'mean' } });
    expect(form().search_type).toBe('optimize');
    expect(form().experiment_name).toBe('tune-tone');
  });

  it('prepares the next search in one click: without what barely matters, with wider ranges', () => {
    show('tune-int8');
    const { names } = { names: Object.entries(best_of('tune-int8').importances).filter(([, v]) => v < 0.05).map(([n]) => n) };
    fireEvent.click(screen.getByTestId('do-unimportant'));
    for (const name of names) expect(name in next_config().search_space).toBe(false);
    expect(next_config().evaluations).toBeGreaterThan(40);
    fireEvent.click(screen.getAllByTestId('do-edge')[0]);
    expect(new URLSearchParams(history.location.search).get('selected_views')).toBe('tuning');
  });

  it("a script's search: the script continues it, and its parameters are copied for Python", () => {
    show('tune-script');
    expect(screen.queryByTestId('continue-search')).toBeNull();
    expect(screen.queryByTestId('run-best')).toBeNull();
    expect(screen.queryAllByTestId(/^do-/)).toEqual([]);
    expect(screen.getByText('The runs of all the evaluations').closest('a')).toHaveAttribute('href', '/kitefin/detector/runs/tune-script');
    fireEvent.click(screen.getByTestId('copy-best'));
    expect(screen.getByText('As a Python dict')).toBeInTheDocument();
  });

  it('says when the best is as good as nothing: no run, nothing to copy', () => {
    const batch = batches['tune-tone'];
    const scores = Object.fromEntries(Object.values(batch.outputs).filter(o => o.output_type === 'optim_iteration').map(o => [o.metrics.iteration, { objective: o.data.tuning.baseline ? 0 : 0.2, feasible: true, violations: {} }]));
    show('tune-tone', { data: { optimization_scores: scores } });
    expect(screen.getByTestId('tile-best')).toHaveTextContent('Nothing better');
    expect(screen.getByTestId('insight-nothing_better')).toBeInTheDocument();
    expect(screen.queryByTestId('run-best')).toBeNull();
  });

  it('opens tunings of before, that compare with nothing', () => {
    const old = { search_space: [{ name: 'score_threshold', type: 'real', low: 0.2, high: 0.45, log: false }], objective: { map: { goal: 'max', weight: 1 } }, config: { search_space: [{ Real: { name: 'score_threshold', low: 0.2, high: 0.45 } }] }, sampler: 'tpe', n_startup_trials: 10 };
    show('tune-int8', { data: { optimization_config: old, optimization_model: undefined } });
    expect(screen.getByTestId('optimization-previous')).toBeInTheDocument();
    expect(screen.getByTestId('tile-best')).toHaveTextContent('Best objective');
    expect(screen.queryByTestId('continue-search')).toBeNull();
    expect(screen.queryByTestId('do-still_improving')).toBeNull();
  });
});
