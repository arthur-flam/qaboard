// Automated tuning on the production build, against a mocked API: the form (pick the parameters, start), and what Tuning analysis shows of
// searches, of a large one too. The batches are real searches: fixtures/make_tuning.py.
import { readFileSync } from 'node:fs';
import { test, expect } from './fixtures/test';

const batches = JSON.parse(readFileSync(new URL('./fixtures/tuning.json', import.meta.url), 'utf8'));
const answers = JSON.parse(readFileSync(new URL('../../tests/fixtures/tuning-config.json', import.meta.url), 'utf8')).answers;

const project = 'kitefin/detector';
const metrics = {
  available_metrics: {
    loss: { label: 'Loss', smaller_is_better: true }, latency_ms: { label: 'Latency', suffix: ' ms', smaller_is_better: true },
    tone_error: { label: 'Tone error', smaller_is_better: true }, noise: { label: 'Noise', smaller_is_better: true }, sharpness: { label: 'Sharpness', smaller_is_better: false },
  },
  main_metrics: ['loss'], default_metric: 'loss',
};
const qatools_config = { project: { name: project, entrypoint: 'qa/main.py' }, inputs: { batches: ['qa/batches.yaml'] }, artifacts: { binaries: { glob: 'build/*' } } };
const commit_with = found => ({
  id: 'abc123', hexsha: 'abc123', project_id: project, branch: 'master', committer_name: 'Alice', message: 'Hello world',
  authored_datetime: '2026-10-26T07:00:00Z', committed_datetime: '2026-10-26T07:00:00Z', latest_output_datetime: '2026-10-26T12:00:00Z',
  batches: found, data: { qatools_config, qatools_metrics: metrics }, parents: [],
});

const errors = [];
const serve = async (page, { found = batches, started = [] } = {}) => {
  errors.length = 0;
  page.on('pageerror', error => errors.push(error.message));
  const commit = commit_with(found);
  const api = {
    '/api/v1/config': {},
    '/api/v1/user/me/': { is_authenticated: true, user_id: 1, user_name: 'alice', full_name: 'Alice', email: 'alice@example.com', login_type: 'local' },
    '/api/v1/projects': { [project]: { id: project, data: { qatools_config, qatools_metrics: metrics }, total_commits: 1 } },
    '/api/v1/project': { id: project, data: { qatools_config, qatools_metrics: metrics } },
    '/api/v1/project/branches': ['master'],
    '/api/v1/commits': [commit],
    '/api/v1/commit': commit,
    '/api/v1/tests/params': answers.one,
    '/api/v1/tests/group': { tests: [{ input_path: 'images/A.jpg', configurations: ['base'] }, { input_path: 'images/B.jpg', configurations: ['base'] }] },
  };
  await page.addInitScript(() => localStorage.setItem('qaboard.release-notes.last-seen', '9999-12-31'));
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() === 'POST' && pathname.endsWith('/abc123/batch')) {
      started.push(route.request().postDataJSON());
      return route.fulfill({ json: {} });
    }
    const key = Object.keys(api).sort((a, b) => b.length - a.length).find(k => pathname.startsWith(k));
    return route.fulfill({ json: key ? api[key] : {} });
  });
};
const open = (page, label) => page.goto(`/${project}/commit/abc123?batch=${label}&selected_views=tuning-analysis`);

test('search automatically: pick what the project describes, limit a metric, start', async ({ page }) => {
  const started = [];
  await serve(page, { found: {}, started });
  await page.goto(`/${project}/commit/abc123?selected_views=tuning`);
  await page.getByTestId('tuning-mode-optimize').click();
  await expect(page.getByTestId('optimize-step-a')).toContainText('Choose the tests in step 1 first');
  await page.getByPlaceholder(/batch/i).first().fill('nightly');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByTestId('choose-parameters').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('checkbox', { name: 'denoise.chip' })).toBeDisabled();
  for (const name of ['denoise.strength', 'color.gamma']) await dialog.getByRole('checkbox', { name, exact: true }).press('Space');
  await dialog.getByRole('button', { name: 'Add 2 parameters' }).click();
  await expect(page.getByTestId('parameter-denoise.strength')).toContainText('now 0.35');
  await expect(page.getByTestId('parameter-color.gamma').getByTestId('curve-preview')).toBeVisible();

  await page.getByLabel('Add a limit').selectOption('latency_ms');
  await page.getByTestId('limit-latency_ms').getByRole('textbox').fill('20');

  await page.getByLabel('Batch label').fill('tune');
  await expect(page.getByTestId('optimize-runs')).toContainText('× 2 tests');
  await expect(page.locator('[data-testid^="optimize-step-"][data-done="true"]')).toHaveCount(3);
  await page.getByTestId('tuning-start').click();
  await expect.poll(() => started.length).toBe(1);
  expect(started[0].tuning_search.search_type).toBe('optimize');
  expect(started[0].tuning_search.parameter_search).toMatch(/constraints:\n\s+latency_ms: \{max: 20\}/);
  expect(errors).toEqual([]);
});

test('what the search found: next to the current values, its curve, and what to do next', async ({ page }) => {
  await serve(page);
  await open(page, 'tune-tone');
  await expect(page.getByTestId('tile-best')).toContainText('% better');
  await expect(page.getByTestId('curve-color.gamma').locator('path').first()).toBeVisible();
  await expect(page.getByTestId('optimization-limits')).toContainText('Latency under 20 ms in every run');
  await page.getByTestId('do-unimportant').click();
  // the form, with the same search and fewer parameters
  await expect(page.getByTestId('optimize-continuing')).toBeVisible();
  await expect(page.getByTestId('parameter-color.gamma')).toBeVisible();
  await expect(page.getByTestId('parameter-sharpen.threshold')).toHaveCount(0);
  await expect(page.getByTestId('optimize-errors')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a search's evaluations aren't in the lists, and its report opens those that failed or run", async ({ page }) => {
  const evaluation = (number, output) => ({
    label: `tune-int8-eval${number}`, data: { evaluation_of: 'tune-int8', evaluation: number },
    outputs: { [`e${number}`]: { ...Object.values(batches['tune-int8'].outputs).find(o => o.output_type !== 'optim_iteration'), id: `e${number}`, ...output } },
  });
  const found = {
    ...batches,
    'tune-int8': { ...batches['tune-int8'], data: { ...batches['tune-int8'].data, optimization_status: 'running' } },
    ...Object.fromEntries([evaluation(13, { is_failed: true, metrics: {} }), evaluation(41, { is_pending: true, is_running: true, metrics: {} })].map(b => [b.label, b])),
  };
  await serve(page, { found });
  await open(page, 'tune-int8');
  await expect(page.getByTestId('optimization-report')).toContainText('Now running: evaluation 41');
  await page.getByRole('group', { name: 'New results' }).getByRole('button', { name: /^Batch: / }).click();
  await expect(page.getByRole('option').filter({ hasText: 'tune-int8' }).first()).toBeVisible();
  await expect(page.getByRole('option').filter({ hasText: 'evaluation' })).toHaveCount(0);
  await expect(page.getByPlaceholder(/Search|Filter/).and(page.locator(':focus'))).toBeVisible();
  await page.keyboard.type('evaluation 13');
  await expect(page.getByRole('option')).toHaveText(/tune-int8 · evaluation 13/);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Logs of evaluation 13' }).click();
  await expect(page).toHaveURL(/batch=tune-int8-eval13/);
  await expect(page.getByRole('group', { name: 'New results' }).getByRole('button', { name: /^Batch: tune-int8 · evaluation 13/ })).toBeVisible();
  expect(errors).toEqual([]);
});

test('asks before it starts a lot of runs', async ({ page }) => {
  const started = [];
  const time = (path, id) => [id, { id, test_input_path: path, test_input_database: '/', output_type: '', configurations: ['base'], extra_parameters: {}, metrics: { compute_time: 600 }, is_failed: false, is_pending: false }];
  await serve(page, { found: { default: { label: 'default', data: {}, outputs: Object.fromEntries([time('images/A.jpg', 1), time('images/B.jpg', 2)]) } }, started });
  await page.goto(`/${project}/commit/abc123?selected_views=tuning`);
  await page.getByTestId('tuning-mode-optimize').click();
  await page.getByPlaceholder(/batch/i).first().fill('nightly');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await page.getByTestId('choose-parameters').click();
  await page.getByRole('dialog').getByRole('checkbox', { name: 'denoise.strength', exact: true }).press('Space');
  await page.getByRole('dialog').getByRole('button', { name: 'Add 1 parameter' }).click();
  await page.getByLabel('Evaluations', { exact: true }).fill('300');
  await page.getByLabel('Batch label').fill('tune');
  await expect(page.getByTestId('tuning-time')).toHaveText(/about 4 days of runs/);
  await page.getByTestId('tuning-start').click();
  const dialog = page.getByRole('dialog', { name: 'Start up to 600 runs?' });
  await expect(dialog).toContainText("It's 300 evaluations × 2 tests.");
  // the keyboard is on the safe choice
  await expect(dialog.getByRole('button', { name: 'Go back' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  expect(started).toHaveLength(0);
  await page.getByTestId('tuning-start').click();
  await page.getByRole('button', { name: 'Start anyway' }).click();
  await expect.poll(() => started.length).toBe(1);
  expect(errors).toEqual([]);
});

test("trade-offs, a search that runs, and a script's", async ({ page }) => {
  await serve(page);
  await open(page, 'tune-int8-tradeoffs');
  await expect(page.getByTestId('pareto')).toContainText('Best trade-offs');
  await open(page, 'tune-int8-running');
  await expect(page.getByTestId('optimization-status')).toHaveText('Running');
  await open(page, 'tune-script');
  await page.getByTestId('copy-best').click();
  await expect(page.getByText('As a Python dict')).toBeVisible();
  await expect(page.getByTestId('run-best')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('a large search: 250 evaluations of 20 parameters, one a table of 4096 numbers', async ({ page }) => {
  const small = batches['tune-tone'];
  const lut = Array.from({ length: 4096 }, (_, i) => (i / 4095) ** 0.5);
  const names = Array.from({ length: 19 }, (_, i) => `block.p${i}`);
  const params = n => ({ lut: lut.map(v => v * (1 + Math.sin(n) / 10)), ...Object.fromEntries(names.map((name, i) => [name, Math.abs(Math.sin(n * (i + 1)))])) });
  const first = Object.values(small.outputs).find(o => o.output_type === 'optim_iteration');
  const outputs = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`e${i}`, {
    ...first, id: `e${i}`, extra_parameters: i ? params(i) : {}, metrics: { ...first.metrics, iteration: i + 1, objective: i ? Math.cos(i) / 5 : 0 },
    data: { tuning: { baseline: i === 0, feasible: i % 7 !== 3, violations: { latency_ms: i % 7 === 3 ? 2 : -1 } } },
  }]));
  const data = { ...small.data, iteration: 250, iterations: 250, importances: Object.fromEntries(['lut', ...names].map((n, i) => [n, 1 / (i + 2)])), optimization_model: { effects: {}, expected_gain: 0.001 },
    optimization_config: { ...small.data.optimization_config, search_space: [{ name: 'lut', type: 'curve', curve: { shape: [4096], value: lut, knobs: [] } }, ...names.map(name => ({ name, type: 'real', low: 0, high: 1, log: false, value: 0.5 }))] } };
  await serve(page, { found: { big: { ...small, label: 'big', data, outputs } } });
  await open(page, 'big');
  await expect(page.getByTestId('curve-lut').locator('path').first()).toBeVisible();
  await expect(page.getByTestId('effect-block.p18')).toBeAttached();
  await page.locator('[data-testid="iterations-table"] th button').first().click();
  // a curve is one parameter, told by how far it is from the current one: never its thousands of numbers
  await expect(page.getByTestId('iterations-table')).toContainText('% on average');
  expect((await page.getByTestId('optimization-report').innerText()).length).toBeLessThan(20_000);
  expect(errors).toEqual([]);
});
