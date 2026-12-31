/**
 * The Annotations page (annotationsPage/): what there is, the filters in the address, the regions side by side, those selected, the one opened.
 * Run with: cd webapp && npm test -- annotationsPage
 */
import { act, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import { RouteMatch, history } from '../../routing/router';
import { route_paths } from '../../routing/route_paths';
import { code, renderWithProviders } from '../../test-utils';
import AnnotationSetsPage from '../AnnotationSetsPage';
import { annotations_path, count_filters, filters_from_query, toggled } from '../annotationsPage/browse';
import { gallery_layout, gallery_rows, move_in_rows } from '../annotationsPage/layout';
import { picture_for, region_view } from '../annotationsPage/regionView';
import { by_namespace } from '../annotationsPage/Rail';
import { without_marks } from '../annotationsPage/Tile';
import { save_snippet } from '../annotationsPage/UseIt';

// the image viewer needs a canvas, that jsdom doesn't have: it loads after some tests, not others
vi.mock('../InputImage', () => ({ default: () => null }));

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
const bob = { id: 2, public_id: 'bobbobbobbobbobb', user_name: 'bob', full_name: 'Bob B' };
const truth = {
  id: 1, public_id: 'truthtruthtrutht', name: 'labels/road-users', description: 'Every car and cyclist', visibility: 'everyone', editors: 'creator', mine: true, can_edit: true, can_share: true,
  created_by: { id: 1, user_name: 'alice', full_name: 'Alice A' }, archived: false, count: 3, inputs: 2,
};
const street = { id: 10, public_id: 'streetstreetstre', name: '1.jpg', path: 'street/1.jpg', database: '/data', image_width: 1000, image_height: 800 };
const note = { ...street, id: 11, public_id: 'notenotenotenote', name: 'a.log', path: 'logs/a.log', image_width: null, image_height: null };
const annotation = (id, fields = {}) => ({
  id, public_id: `annotation${id}`.padEnd(16, 'x'), set_id: 1, labels: ['car'], label: 'car', description: '', region: { type: 'bbox', x: 10, y: 20, w: 100, h: 50 },
  version: 1, can_edit: true, created_by: { id: 1, user_name: 'alice', full_name: 'Alice A' }, input: street, ...fields,
});
const three = [
  annotation(1),
  annotation(2, { labels: [], label: null, description: 'What is this?', region: { type: 'point', x: 500, y: 400 } }),
  annotation(3, { labels: ['overheating'], label: 'overheating', region: { type: 'lines', first_line: 12, last_line: 13, quote: 'too hot\nstop' }, input: note }),
];
const summary = {
  total: 3, inputs: 2, project_inputs: 8, annotated: 2, sets: [truth], labels: [{ label: 'car', count: 1, inputs: 1 }, { label: 'overheating', count: 1, inputs: 1 }], labels_total: 2, unlabeled: 1,
  types: [{ type: 'bbox', count: 1 }, { type: 'point', count: 1 }, { type: 'lines', count: 1 }], people: [{ user: { id: 1, user_name: 'alice', full_name: 'Alice A' }, count: 2 }, { user: bob, count: 1 }],
  weeks: [['2026-01-05', 0], ['2026-01-12', 2], ['2026-01-19', 1], ['2026-01-26', 1]], last_at: '2026-01-27T10:00:00Z',
};
const nothing = { ...summary, total: 0, inputs: 0, annotated: 0, sets: [], labels: [], labels_total: 0, unlabeled: 0, types: [], people: [], weeks: [] };

const renderPage = (search = '', overrides = {}, user = alice) => {
  const served = {
    '/api/v1/annotations/summary': summary, '/api/v1/annotations?': { annotations: three, sets: [truth], total: 3 }, '/api/v1/annotation-sets': { sets: [truth], can_create: true }, ...overrides,
  };
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    calls.push(url);
    const key = Object.keys(served).sort((a, b) => b.length - a.length).find(k => url.startsWith(k));
    const answer = key ? served[key] : {};
    const [status, data] = typeof answer === 'function' ? answer(url) : [200, answer];
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  history.replace(`/p/annotations${search}`);
  renderWithProviders(
    <HistoryRouter history={history}><RouteMatch match={{ path: route_paths.annotations, url: '/p/annotations', params: { project_id: 'p' } }}><AnnotationSetsPage/></RouteMatch></HistoryRouter>,
    { user, siteConfig: {} },
  );
  return calls;
};
const params = () => new URLSearchParams(window.location.search);
const tile = name => screen.findByRole('gridcell', { name: named(name) });
const named = name => new RegExp(`Select ${name}$`);

beforeEach(() => vi.stubGlobal('scrollTo', vi.fn()));
afterEach(() => vi.unstubAllGlobals());

test('what there is, and where its numbers lead', async () => {
  renderPage();
  expect(await screen.findByText('3 annotations')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '2 of 8 inputs annotated' })).toHaveAttribute('href', '/p/inputs?has_annotations=1');
  expect(screen.getByRole('link', { name: '6 without any' })).toHaveAttribute('href', '/p/inputs?without_annotations=1');
  expect(screen.getByRole('button', { name: /^Jan 12 – 18: 2 annotations/ })).toBeEnabled();
  expect(screen.getByRole('button', { name: /^Jan 5 – 11/ })).toBeDisabled();
});

test('a chart of weeks only when several have something', async () => {
  renderPage('', { '/api/v1/annotations/summary': { ...summary, weeks: [['2026-01-19', 0], ['2026-01-26', 3]], last_at: new Date(Date.now() - 2 * 3600 * 1000 - 5000).toISOString() } });
  expect(await screen.findByText('last one 2 hours ago')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Jan 26/ })).not.toBeInTheDocument();
});

test('links written by hand have names', async () => {
  renderPage('?set=labels/road-users&by=bob');
  expect(await screen.findByRole('region', { name: 'The set labels/road-users' })).toBeInTheDocument();
  const people = screen.getByRole('region', { name: 'People' });
  expect(within(people).getByRole('button', { name: /Bob B/, pressed: true })).toBeInTheDocument();
  fireEvent.click(within(people).getByRole('button', { name: /Bob B/ }));
  await waitFor(() => expect(params().get('by')).toBe(null));
  expect(params().get('set')).toBe('labels/road-users');
});

test('descriptions show without Markdown marks', () => {
  expect(without_marks('They paid **twice**, `see` [the ticket](https://example.com/1)')).toBe('They paid twice, see the ticket');
  expect(without_marks('# Title\n- _one_\n> *two*')).toBe('Title\none\ntwo');
  // not marks
  for (const text of ['snake_case_name and a__b', '2 * 3 * 4', 'gain -5', 'a[0] (first)']) expect(without_marks(text)).toBe(text);
});

test('each region says its label, why, and where it is', async () => {
  renderPage();
  expect(await tile('car, box on 1.jpg')).toHaveTextContent('labels/road-users');
  expect(await tile('no label, point on 1.jpg')).toHaveTextContent('What is this?');
  const lines = await tile('overheating, lines on a.log');
  expect(lines).toHaveTextContent('too hot');
  expect(lines).toHaveTextContent('12');
});

test('filters are in the address, several at once, and are asked to the server', async () => {
  const calls = renderPage();
  const labels = await screen.findByRole('region', { name: 'Labels' });
  fireEvent.click(within(labels).getByRole('button', { name: 'car 1' }));
  fireEvent.click(within(labels).getByRole('button', { name: 'overheating 1' }));
  fireEvent.click(within(labels).getByRole('button', { name: 'No label 1' }));
  await waitFor(() => expect(params().getAll('label')).toEqual(['car', 'overheating']));
  expect(params().get('unlabeled')).toBe('1');
  await waitFor(() => expect(calls.some(url => url.startsWith('/api/v1/annotations?') && new URLSearchParams(url.split('?')[1]).getAll('label').join() === 'car,overheating,')).toBe(true));
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(window.location.search).toBe(''));
});

test('one set filtered says what it is for, and how to use it', async () => {
  renderPage(`?set=${truth.public_id}`);
  const set = await screen.findByRole('region', { name: 'The set labels/road-users' });
  expect(set).toHaveTextContent('Every car and cyclist');
  expect(within(set).getByRole('link', { name: 'Draw in it' })).toHaveAttribute('href', '/p/inputs');
  expect(within(set).queryByText(code(/annotations\.find/))).not.toBeInTheDocument();
  fireEvent.click(within(set).getByRole('button', { name: 'Use it' }));
  expect(within(set).getByText(code(/annotations\.find\(\n {4}"labels\/road-users"/))).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '6 without any' })).toHaveAttribute('href', `/p/inputs?annotation_set=${truth.public_id}&without_annotations=1`);
});

test('the keyboard goes through the tiles, and selects them', async () => {
  renderPage();
  const first = await tile('car, box on 1.jpg');
  act(() => first.focus());
  fireEvent.keyDown(first, { key: ' ' });
  expect(first).toHaveAttribute('aria-selected', 'true');
  fireEvent.keyDown(first, { key: 'End' });
  await waitFor(() => expect(screen.getByRole('gridcell', { name: named('overheating, lines on a.log') })).toHaveFocus());
  fireEvent.keyDown(document.activeElement, { key: ' ' });
  const bar = screen.getByRole('group', { name: 'Selected regions' });
  expect(within(bar).getByRole('button', { name: 'Save as collection' })).toBeEnabled();
  // they are on two inputs
  expect(within(bar).queryByRole('link', { name: 'Open in Inputs' })).not.toBeInTheDocument();
  fireEvent.keyDown(document.activeElement, { key: 'Escape' });
  expect(screen.queryByRole('group', { name: 'Selected regions' })).not.toBeInTheDocument();
});

test('one opens over the page, then the next, and closing leaves the filters', async () => {
  renderPage('?label=car&sort=oldest');
  fireEvent.click(await tile('car, box on 1.jpg'));
  expect(await screen.findByRole('dialog', { name: '1.jpg, 1 of 3' })).toBeInTheDocument();
  expect(params().get('annotation')).toBe(three[0].public_id);
  fireEvent.click(screen.getByRole('button', { name: 'Next annotation' }));
  await waitFor(() => expect(params().get('annotation')).toBe(three[1].public_id));
  fireEvent.click(screen.getByRole('button', { name: 'Close the viewer' }));
  await waitFor(() => expect(window.location.search).toBe('?label=car&sort=oldest'));
});

test('a link opens an annotation that the first page does not have, or says it is gone', async () => {
  const far = annotation(9, { labels: ['truck'], label: 'truck' });
  renderPage(`?annotation=${far.public_id}`, { '/api/v1/annotations?': url => [200, { annotations: url.includes('annotation=') ? [far] : three, sets: [truth], total: 3 }] });
  expect(await screen.findByRole('dialog', { name: '1.jpg, 1 of 1' })).toBeInTheDocument();
});
test('a link to a deleted annotation', async () => {
  renderPage('?annotation=gonegonegonegone', { '/api/v1/annotations?': url => [200, { annotations: url.includes('annotation=') ? [] : three, sets: [truth], total: 3 }] });
  expect(await screen.findByText("This annotation isn't here anymore")).toBeInTheDocument();
});

test('nothing matches: it says it, and clears the filters', async () => {
  renderPage('?q=zebra', { '/api/v1/annotations/summary': nothing, '/api/v1/annotations?': { annotations: [], sets: [], total: 0 } });
  expect(await screen.findByText('Nothing has “zebra” with these filters.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(window.location.search).toBe(''));
});

test('no annotation yet: every kind of them, and how to start', async () => {
  renderPage('', { '/api/v1/annotations/summary': nothing, '/api/v1/annotations?': { annotations: [], sets: [], total: 0 }, '/api/v1/annotation-sets': { sets: [], can_create: true } });
  expect(await screen.findByRole('heading', { name: 'No annotations on the inputs of p yet' })).toBeInTheDocument();
  expect(within(screen.getByRole('list', { name: 'What you can mark' })).getAllByRole('listitem')).toHaveLength(6);
  expect(screen.getByRole('link', { name: 'Browse inputs' })).toHaveAttribute('href', '/p/inputs');
  expect(screen.getByText(code(/^qa annotations import labels\/road-users labels.json .* --project p$/))).toBeInTheDocument();
});

test('importing: boxes, or the outlines too, or from Python', async () => {
  renderPage();
  fireEvent.click(await screen.findByRole('button', { name: 'Import…' }));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).queryByText(code(/--outlines/))).not.toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole('switch', { name: /Import the outlines too/ }));
  expect(within(dialog).getByText(code(/^qa annotations import .* --outlines --project p$/))).toBeInTheDocument();
  expect(save_snippet('p', 'a/b')).toContain('"region": None');
});

test('the server fails: it says so', async () => {
  renderPage('', { '/api/v1/annotations?': () => [403, { error: 'You cannot see this project.' }], '/api/v1/annotations/summary': () => [403, { error: 'You cannot see this project.' }] });
  expect(await screen.findByText(/You cannot see this project/)).toBeInTheDocument();
});

describe('the address', () => {
  test('filters, from the query', () => {
    const filters = filters_from_query({ set: 'a,b', label: ['x', 'y'], type: ['bbox', 'nope'], week: '2026-13', unlabeled: '1' });
    expect(filters).toMatchObject({ sets: ['a', 'b'], labels: ['x', 'y'], types: ['bbox'], week: '', unlabeled: true });
    expect(count_filters(filters)).toBe(6);
    expect(toggled(filters, 'set', 'a')).toEqual({ set: 'b' });
    expect(toggled(filters, 'type', 'bbox')).toEqual({ type: '' });
  });
  test('links to it', () => {
    expect(annotations_path('g/p', { set: 'a', label: ['x', 'y'], q: '' })).toBe('/g/p/annotations?set=a&label=x&label=y');
    expect(annotations_path('p')).toBe('/p/annotations');
  });
});

describe('the rows of the gallery', () => {
  const items = ['a', 'a', 'a', 'b'].map((label, i) => ({ id: i, labels: [label], group_count: label === 'a' ? 3 : 5 }));
  const rows = gallery_rows({ items, count: 8, group: 'label', columns: 2 });
  test('a header per group, with all it has', () => {
    expect(rows).toEqual([
      { header: 'a', count: 3, first: 0 }, { start: 0, end: 2 }, { start: 2, end: 3 }, { header: 'b', count: 5, first: 3 }, { start: 3, end: 4 }, { loading: true }, { loading: true },
    ]);
    expect(gallery_rows({ items: [], count: 5, columns: 2 })).toEqual([{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 5 }]);
  });
  test('up and down go over the headers, in the same column', () => {
    expect(move_in_rows(rows, 1, 'ArrowDown', 4)).toBe(2);
    expect(move_in_rows(rows, 2, 'ArrowDown', 4)).toBe(3);
    expect(move_in_rows(rows, 3, 'ArrowUp', 4)).toBe(2);
    expect(move_in_rows(rows, 0, 'ArrowLeft', 4)).toBe(0);
    expect(move_in_rows(rows, 0, 'x', 4)).toBeNull();
  });
  test('tiles fill the width', () => {
    expect(gallery_layout(916, 'm').columns).toBe(4);
    expect(gallery_layout(0).columns).toBe(1);
  });
});

describe('what shows a region', () => {
  const size = { width: 1000, height: 800 };
  test('with some of what is around it, inside the image', () => {
    const view = region_view({ type: 'bbox', x: 0, y: 0, w: 100, h: 50 }, size);
    expect(view).toMatchObject({ x: 0, y: 0 });
    expect(view.w).toBeGreaterThan(100);
    expect(view.w / view.h).toBeCloseTo(4 / 3);
  });
  test('a point shows more of it', () => expect(region_view({ type: 'point', x: 500, y: 400 }, size).w).toBeGreaterThanOrEqual(200));
  test('unknown size: no view', () => expect(region_view({ type: 'bbox', x: 0, y: 0, w: 1, h: 1 }, null)).toBeNull());
  test('small regions of big images need more pixels', () => {
    const input = { ...street, thumbnail_url: undefined };
    expect(picture_for('p', input, { w: 1000 }, size, 200)).not.toBe(picture_for('p', input, { w: 200 }, size, 200));
  });
});

test('sets that share a namespace are together', () => {
  const sets = ['noise/b', 'x/one', 'noise/a', 'plain'].map(name => ({ name }));
  expect(by_namespace(sets).map(({ name, sets }) => [name, sets.map(s => s.name)])).toEqual([['noise/', ['noise/a', 'noise/b']], ['', ['plain']], ['', ['x/one']]]);
});
