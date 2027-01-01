// What people do over several pages with annotations: draw, find them, make a collection of them, run on it, disagree. Against a mocked server that keeps
// what it's sent, so that each page shows what the one before did. Each page apart: inputs.spec.js and the unit tests.
import { test, expect } from './fixtures/test';
import { png } from './fixtures/iiif';

const project = 'group/repo';
const day = '2026-09-02T10:00:00Z';
const commit = { id: 'abc123', hexsha: 'abc123', project_id: project, branch: 'master', committer_name: 'Alice A', message: 'Hello world', authored_datetime: day, committed_datetime: day, latest_output_datetime: day, batches: {}, data: {}, parents: [] };
const input = (id, name) => ({ id, database: '/data', path: `street/${name}`, name, folder: 'street', runs: 1, image_width: 400, image_height: 200, first_run_at: day, last_run_at: day });
const inputs = [input(31, 'a.png'), input(32, 'b.png')];
const picture = png(400, 200, (x, y) => [x % 256, y, 128]);
const alice = { id: 1, user_name: 'alice', full_name: 'Alice A' }, bob = { id: 2, user_name: 'bob', full_name: 'Bob B' };

const count_by = (list, key_of) => [...Map.groupBy(list, key_of)].map(([key, { length: count }]) => ({ key, count })).sort((a, b) => b.count - a.count);
const newServer = (annotations = []) => ({
  set: { id: 1, name: 'labels/road', description: '', visibility: 'everyone', editors: 'everyone', project: null, created_by: alice, archived: false, inherited: false, labels: ['car', 'bus'] },
  annotations: annotations.map((fields, i) => ({ id: 100 + i, set_id: 1, labels: [], description: '', version: 1, created_by: alice, created_at: day, ...fields })),
  // [{version, members: [{input, region}]}], the first version first
  name: null, versions: [], batches: [],
});

// `server`, as `me` sees it. The rules are those of backend/backend/inputs/
const serve = async (page, server, me = alice) => {
  const sets = () => [{ ...server.set, mine: me.id === 1, can_edit: true, can_share: me.id === 1, count: server.annotations.length, inputs: new Set(server.annotations.map(a => a.input_id)).size }];
  const shown = a => ({ ...a, can_edit: true });
  // what someone says of the whole input is theirs: others say something else
  const disputed = () => server.annotations.filter(a => !a.region && new Set(server.annotations.filter(b => !b.region && b.input_id === a.input_id).map(b => b.labels.join())).size > 1);
  const matching = params => (params.get('disagree') ? disputed() : server.annotations).filter(a => !params.has('label') || params.getAll('label').some(label => label.split(',').some(one => a.labels.includes(one))));
  const summary = params => {
    const found = matching(params), of = found.map(a => a.input_id);
    return {
      total: found.length, inputs: new Set(of).size, coverage: { annotated: new Set(server.annotations.map(a => a.input_id)).size, of: inputs.length, all_inputs: inputs.length, kinds: [] }, unlisted: { count: 0, missing_files: 0 },
      disagreements: { count: disputed().length, inputs: new Set(disputed().map(a => a.input_id)).size }, sets: sets(),
      labels: count_by(server.annotations.flatMap(a => a.labels), label => label).map(({ key, count }) => ({ label: key, count, inputs: 1 })), labels_total: new Set(server.annotations.flatMap(a => a.labels)).size,
      unlabeled: server.annotations.filter(a => !a.labels.length).length, types: count_by(found, a => a.region?.type ?? 'whole').map(({ key, count }) => ({ type: key, count })),
      people: [alice, bob].map(user => ({ user, count: found.filter(a => a.created_by.id === user.id).length })).filter(({ count }) => count), weeks: [], last_at: day,
    };
  };
  // a collection keeps its regions as they were
  const saved = ({ input: input_id, region }) => {
    const { region: place, labels, version } = server.annotations.find(a => a.id === region.annotation.id);
    return { input: input_id, region: { ...place, image_width: 400, image_height: 200, annotation: { id: region.annotation.id, labels, version, set: server.set.name } } };
  };
  const latest = () => server.versions.at(-1);
  const version_of = ({ version, members }) => ({ version, size: members.length, regions: members.length, region_inputs: new Set(members.map(m => m.input)).size, created_by: alice, created_at: day, notes: '' });
  const collection = () => ({ id: 7, project, name: server.name, description: '', created_by: alice, created_at: day, updated_at: day, archived: false, latest_version: latest().version, size: latest().members.length, shared: true, mine: true, can_edit: true, favorite: false, pinned_for: [], inherited: false });
  const changed = () => {
    const regions = latest().members.flatMap(({ input: id, region }) => {
      const now = server.annotations.find(a => a.id === region.annotation.id);
      const changes = [['moved', ['x', 'y', 'w', 'h'].some(key => now.region[key] !== region[key])], ['relabeled', now.labels.join() !== region.annotation.labels.join()]].filter(([, is]) => is).map(([name]) => name);
      return changes.length ? [{ input: inputs.find(i => i.id === id), region, changes, now: { region: now.region, labels: now.labels, description: now.description } }] : [];
    });
    return { version: latest().version, total: regions.length, counts: Object.fromEntries(count_by(regions.flatMap(r => r.changes), name => name).map(({ key, count }) => [key, count])), regions };
  };

  const answers = [
    [/^config$/, () => ({})],
    [/^user\/me\/$/, () => ({ is_authenticated: true, is_active: true, user_id: me.id, user_name: me.user_name, full_name: me.full_name, login_type: 'local' })],
    [/^projects$/, () => ({ [project]: { id: project, data: { qatools_config: {} }, latest_commit_datetime: day, total_commits: 1 } })],
    [/^project$/, () => ({ qatools_config: {} })],
    [/^project\/branches$/, () => ['master']],
    [/^commits$/, () => [commit]],
    [/^batches$/, () => []],
    [/^annotation-sets\/\d+\/labels$/, () => ({ labels: [] })],
    [/^annotation-sets$/, () => ({ sets: sets(), can_create: true, own_set_name: `${me.user_name}/annotations` })],
    [/^annotation-sets\/\d+$/, () => sets()[0]],
    [/^annotations\/summary$/, ({ params }) => summary(params)],
    [/^annotations\/(\d+)$/, ({ id, body }) => {
      const annotation = server.annotations.find(a => a.id === id), { region, project: _project, version: _version, ...fields } = body;
      Object.assign(annotation, fields, region ? { region: { ...annotation.region, ...region } } : {}, { version: annotation.version + 1 });
      return shown(annotation);
    }],
    [/^annotations$/, ({ params }) => ({
      annotations: matching(params).map(a => ({ ...shown(a), label: a.labels[0] ?? null, input: inputs.find(i => i.id === a.input_id), group_count: 2 })), sets: sets(), total: matching(params).length,
    })],
    [/^inputs$/, () => ({ inputs, total: inputs.length, databases: [], root: '/data', location: '/data', here: 0, folders: [], metadata: [], dates: {} })],
    [/^inputs\/(\d+)\/annotations$/, ({ id, method, body }) => {
      if (method === 'GET') return { annotations: server.annotations.filter(a => a.input_id === id).map(shown), sets: sets(), image_width: 400, image_height: 200 };
      const { set: _set, project: _project, ...fields } = body;
      server.annotations.push({ id: 100 + server.annotations.length, set_id: 1, input_id: id, labels: [], description: '', region: null, ...fields, version: 1, created_by: me, created_at: day });
      return shown(server.annotations.at(-1));
    }],
    [/^inputs\/(\d+)$/, ({ id }) => ({ ...inputs.find(i => i.id === id), runs: [] })],
    [/^collections$/, ({ method, body }) => {
      if (method === 'GET') return { collections: server.name ? [collection()] : [], can_create: true, can_share: true };
      server.name = body.name;
      server.versions.push({ version: 1, members: body.inputs.map(saved) });
      return { ...collection(), version: version_of(latest()) };
    }],
    [/^collections\/7$/, () => ({ ...collection(), version: version_of(latest()), versions: server.versions.map(version_of).toReversed() })],
    [/^collections\/7\/inputs$/, () => ({ inputs: latest().members.map(({ input: id, region }) => ({ ...inputs.find(i => i.id === id), region })), total: latest().members.length })],
    [/^collections\/7\/summary$/, () => ({
      version: latest().version, inputs: 1, members: latest().members.length, regions: latest().members.length, region_inputs: 1, kinds: [{ kind: 'image', count: 1 }], location: '/data', here: 0, folders: [], metadata: [],
      annotations: { annotated: 1, of: 1, labels: [] }, region_types: [{ type: 'bbox', count: latest().members.length }], region_labels: [], missing_files: 0, never_run: 0,
    })],
    [/^collections\/7\/batches$/, () => ({ batches: server.batches, next: null })],
    [/^collections\/7\/changed-regions$/, changed],
    [/^collections\/7\/versions$/, ({ body }) => {
      expect(body).toMatchObject({ base_version: latest().version, update_regions: true });
      server.versions.push({ version: latest().version + 1, members: latest().members.map(saved) });
      return { ...collection(), version: version_of(latest()) };
    }],
  ];
  await page.addInitScript(() => localStorage.setItem('qaboard.release-notes.last-seen', '9999-12-31'));
  await page.route('**/api/v1/**', route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1/', '');
    if (/^inputs\/\d+\/(file|thumbnail)$/.test(path)) return route.fulfill({ body: picture, contentType: 'image/png' });
    const [pattern, answer] = answers.find(([one]) => one.test(path)) ?? [/^/, () => ({})];
    return route.fulfill({ json: answer({ id: Number(pattern.exec(path)[1]), params: url.searchParams, method: request.method(), body: request.postDataJSON() }) });
  });
};

const seen = [];
const watch = page => {
  page.on('console', message => message.type() === 'error' && !/Failed to load resource/.test(message.text()) && seen.push(message.text()));
  page.on('pageerror', error => seen.push(error.message));
};
test.beforeEach(({ page }) => { seen.length = 0; watch(page); });
test.afterEach(() => expect(seen, 'errors in the browser console').toEqual([]));

const drag = async (page, from, to) => {
  const box = await page.getByTestId('qiv-region-editor').boundingBox();
  const at = ([x, y]) => [box.x + box.width * x, box.y + box.height * y];
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at(to), { steps: 6 });
  await page.mouse.up();
};
const opened = async (page, name) => {
  const viewer = page.getByRole('dialog', { name });
  await expect(viewer.locator('.qiv-zoom')).toHaveText(/%/);
  return viewer;
};
const tile = (page, name) => page.getByRole('gridcell', { name, exact: true });
const box = (x, labels) => ({ input_id: 31, labels, region: { type: 'bbox', x, y: 20, w: 60, h: 40, image_width: 400, image_height: 200 } });

test('a region drawn and labeled in the viewer is on the Annotations page, by its label, and follows when it is relabeled', async ({ page }) => {
  const server = newServer();
  await serve(page, server);
  await page.goto(`/${project}/inputs?input=31`);
  await opened(page, /a\.png/);
  await page.keyboard.press('r');
  await drag(page, [0.2, 0.2], [0.4, 0.5]);
  await page.keyboard.type('truck');
  await page.keyboard.press('Enter');
  await expect.poll(() => server.annotations.map(a => a.labels)).toEqual([['truck']]);

  await page.goto(`/${project}/annotations`);
  const filters = page.getByRole('complementary', { name: 'Filters' });
  await filters.getByRole('button', { name: /^truck/ }).click();
  await expect(page).toHaveURL(/label=truck/);
  await tile(page, 'truck, box on a.png').click();
  const viewer = await opened(page, /a\.png/);
  await expect(viewer.getByRole('region', { name: 'Selected annotation' })).toBeVisible();
  await page.keyboard.press('1');
  await expect.poll(() => server.annotations[0].labels).toEqual(['car']);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(tile(page, 'car, box on a.png')).toBeVisible();
  // the list and its counts stay as they were until people say so
  await page.getByRole('button', { name: "1 here doesn't match anymore: refresh the list" }).click();
  await expect(page.getByRole('heading', { name: 'No annotation matches' })).toBeVisible();
  await expect(filters.getByRole('button', { name: /^car\s*1$/ })).toBeVisible();
});

test('regions picked there make a collection, that says when one moved, and is run on', async ({ page }) => {
  const server = newServer([box(20, ['car']), box(120, ['bus']), box(220, ['car'])]);
  await serve(page, server);
  await page.goto(`/${project}/annotations`);
  await tile(page, 'bus, box on a.png').getByRole('checkbox').click();
  await tile(page, 'car, box on a.png').first().getByRole('checkbox').click();
  const bar = page.getByRole('region', { name: 'Selection' });
  await expect(bar).toContainText('2 annotations selected');
  await bar.getByRole('button', { name: 'Collection' }).click();
  await page.getByRole('menuitem', { name: 'Save as collection…' }).click();
  const dialog = page.getByRole('dialog', { name: /collection/i });
  await dialog.getByRole('textbox', { name: 'Collection name' }).fill('street/hard');
  await dialog.getByRole('button', { name: 'Save collection' }).click();
  await expect.poll(() => server.versions.length).toBe(1);

  // its page: what each region is, cut out of its image
  await page.goto(`/${project}/collections/7`);
  await expect(page.getByRole('heading', { name: /hard/ })).toBeVisible();
  await expect(page.getByRole('img', { name: /^A region of the input/ })).toHaveCount(2);
  await expect(page.getByText(/changed since/)).toHaveCount(0);

  // one moves, in the viewer
  await page.goto(`/${project}/annotations?annotation=101`);
  const viewer = await opened(page, /a\.png/);
  await expect(viewer.getByRole('region', { name: 'Selected annotation' })).toContainText('bus');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => server.annotations[1].region.x).toBe(130);

  await page.goto(`/${project}/collections/7`);
  await expect(page.getByText('1 region changed since it was saved: 1 moved')).toBeVisible();
  await page.getByRole('button', { name: 'Update it' }).click();
  await expect(page.getByText(/changed since/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^@2.*pick another version/ })).toBeVisible();
  expect(server.versions.map(({ members }) => members.map(({ region }) => region.x).sort((a, b) => a - b))).toEqual([[20, 120], [20, 130]]);

  await page.getByRole('button', { name: 'How to run on it' }).first().click();
  const how = page.getByRole('dialog', { name: /^How to run on/ });
  await expect(how.getByLabel('qa/batches.yaml')).toContainText('street/hard@2');
  await page.keyboard.press('Escape');

  // they ran it
  const runs = page.getByRole('region', { name: 'Batches that ran on it' });
  await expect(runs).toContainText(/None yet|has not run yet/);
  server.batches = [{ id: 4, label: 'hard', project, commit: 'abc123', branch: 'master', message: 'Hello world', user_name: 'alice', committer_name: 'Alice A', last_run_at: day, runs: 2, pending: 0, failed: 0, deleted: 0, versions: [2] }];
  await page.reload();
  await expect(runs.getByRole('link', { name: /hard/ })).toContainText('@2');
  await expect(runs.getByRole('link', { name: /hard/ })).toHaveAttribute('href', /commit\/abc123\?batch=hard$/);
});

test('two people say different things of an image: who said what, side by side', async ({ page, context }) => {
  const server = newServer();
  const other = await context.newPage();
  watch(other);
  for (const [tab, me, label] of [[page, alice, 'good'], [other, bob, 'bad']]) {
    await serve(tab, server, me);
    await tab.goto(`/${project}/inputs?input=32`);
    await opened(tab, /b\.png/);
    await tab.keyboard.press('t');
    await tab.keyboard.type(label);
    await tab.keyboard.press('Enter');
    await expect.poll(() => server.annotations.at(-1)?.labels).toEqual([label]);
  }
  await page.goto(`/${project}/annotations`);
  await page.getByRole('button', { name: 'People disagree 2' }).click();
  // in one row, under the image they're about
  await expect(page.getByRole('row', { name: 'good, whole input on b.png, by Alice A bad, whole input on b.png, by Bob B' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open it: /data/street/b.png' })).toBeVisible();
});
