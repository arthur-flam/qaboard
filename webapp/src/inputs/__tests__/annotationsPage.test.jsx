/**
 * The Annotations page (annotationsPage/): what there is, the filters in the address, the regions side by side, those selected, the one opened.
 * Run with: cd webapp && npm test -- annotationsPage
 */
import { InfiniteQueryObserver } from '@tanstack/react-query';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import { RouteMatch, history } from '../../routing/router';
import { toaster } from '../../toaster';
import { route_paths } from '../../routing/route_paths';
import { code, makeQueryClient, renderWithProviders } from '../../test-utils';
import { usePrefsStore } from '../../stores/prefs';
import { inputAnnotationsKey } from '../annotations';
import { annotated_from, note_annotated_from, useAnnotatedFrom } from '../annotatedFrom';
import { is_default_database } from '../api';
import AnnotationsPage from '../AnnotationsPage';
import { annotations_path, annotationsQuery, count_filters, filters_from_query, toggled, view_from_query } from '../annotationsPage/browse';
import { gallery_layout, gallery_rows, move_in_rows } from '../annotationsPage/layout';
import { picture_for, region_view } from '../annotationsPage/regionView';
import { useUnsavedStore } from '../keepTrying';
import { by_namespace } from '../annotationsPage/Rail';
import { without_marks } from '../../utils/withoutMarks';
import { Described } from '../Described';
import { import_command, save_snippet } from '../annotationsPage/UseIt';
import './viewerCode';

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
  total: 3, inputs: 2, coverage: { annotated: 2, of: 8, all_inputs: 8, kinds: [] }, unlisted: { count: 0, missing_files: 0 }, sets: [truth], labels: [{ label: 'car', count: 1, inputs: 1 }, { label: 'overheating', count: 1, inputs: 1 }], labels_total: 2, unlabeled: 1,
  types: [{ type: 'bbox', count: 1 }, { type: 'point', count: 1 }, { type: 'lines', count: 1 }], people: [{ user: { id: 1, user_name: 'alice', full_name: 'Alice A' }, count: 2 }, { user: bob, count: 1 }],
  weeks: [{ week: '2026-01-05', count: 0 }, { week: '2026-01-12', count: 2 }, { week: '2026-01-19', count: 1 }, { week: '2026-01-26', count: 1 }], last_at: '2026-01-27T10:00:00Z',
};
const nothing = { ...summary, total: 0, inputs: 0, coverage: { ...summary.coverage, annotated: 0 }, sets: [], labels: [], labels_total: 0, unlabeled: 0, types: [], people: [], weeks: [] };

const renderPage = (search = '', overrides = {}, user = alice, options = {}) => {
  const served = {
    '/api/v1/annotations/summary': summary, '/api/v1/annotations?': { annotations: three, sets: [truth], total: 3 }, '/api/v1/annotation-sets': { sets: [truth], can_create: true }, ...overrides,
  };
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    calls.push(url);
    const key = Object.keys(served).sort((a, b) => b.length - a.length).find(k => url.startsWith(k));
    const answer = key ? served[key] : {};
    const [status, data] = typeof answer === 'function' ? answer(url, options) : [200, answer];
    return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  history.replace(`/p/annotations${search}`);
  renderWithProviders(
    <HistoryRouter history={history}><RouteMatch match={{ path: route_paths.annotations, url: '/p/annotations', params: { project_id: 'p' } }}><AnnotationsPage/></RouteMatch></HistoryRouter>,
    { user, siteConfig: {}, ...options },
  );
  return calls;
};
const params = () => new URLSearchParams(window.location.search);
const tile = name => screen.findByRole('gridcell', { name: named(name) });
const named = name => new RegExp(`^${name}$`);

beforeEach(() => vi.stubGlobal('scrollTo', vi.fn()));
afterEach(() => { vi.unstubAllGlobals(); vi.mocked(toaster.show).mockClear(); });

test('what there is, and where its numbers lead', async () => {
  renderPage();
  expect(await screen.findByText('3 annotations')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '2 of 8 inputs annotated' })).toHaveAttribute('href', '/p/inputs?has_annotations=1');
  expect(screen.getByRole('link', { name: '6 without any' })).toHaveAttribute('href', '/p/inputs?without_annotations=1');
  expect(screen.getByRole('button', { name: /^Jan 12 – 18: 2 annotations/ })).toBeEnabled();
  expect(screen.getByRole('button', { name: /^Jan 5 – 11/ })).toBeDisabled();
});

test('a chart of weeks only when several have something', async () => {
  renderPage('', { '/api/v1/annotations/summary': { ...summary, weeks: [{ week: '2026-01-19', count: 0 }, { week: '2026-01-26', count: 3 }], last_at: new Date(Date.now() - 2 * 3600 * 1000 - 5000).toISOString() } });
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

// (they took from seconds to minutes, with the gallery frozen: each letter was the start of another search)
test.each([
  ['newlines', '\n'.repeat(100_000)], ['brackets', '['.repeat(100_000)], ['links that never end', '[x]('.repeat(25_000)], ['marks that open', '~~a '.repeat(25_000)], ['stars', '*'.repeat(100_000)], ['one word', 'a'.repeat(100_000)],
])('a description of 100,000 characters is read at once: %s', (_, text) => {
  const start = performance.now();
  without_marks(text);
  render(<Described text={text.replaceAll('\n', ' ')}/>);
  expect(performance.now() - start).toBeLessThan(1000);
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
  expect(within(await tile('car, box on 1.jpg')).getByTitle('car in labels/road-users, by Alice A')).toBeInTheDocument();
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
  // grouped, it's another order
  act(() => history.push('/p/annotations?group=label'));
  await waitFor(() => expect(calls.at(-1)).toContain('group_by=label'));
});

test('one set filtered says what it is for, and how to use it', async () => {
  renderPage(`?set=${truth.public_id}`);
  const set = await screen.findByRole('region', { name: 'The set labels/road-users' });
  expect(set).toHaveTextContent('Every car and cyclist');
  expect(within(set).queryByText(code(/annotations\.find/))).not.toBeInTheDocument();
  fireEvent.click(within(set).getByRole('button', { name: 'Use it' }));
  expect(within(set).getByText(code(/annotations\.find\(\n {4}"labels\/road-users"/))).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '6 without any' })).toHaveAttribute('href', `/p/inputs?annotation_set=${truth.public_id}&without_annotations=1`);
});

// bug: "Annotate the next one" there saved in another set than the one shown, without a word
test("in a set that only its owner edits, the button names the one that people annotate in", async () => {
  const theirs = { ...truth, mine: false, can_edit: false, can_share: false, created_by: bob };
  renderPage(`?set=${truth.public_id}`, {
    '/api/v1/annotations/summary': { ...summary, sets: [theirs] }, '/api/v1/annotation-sets': { sets: [theirs], can_create: true, own_set_name: 'alice/annotations' }, '/api/v1/inputs?': { inputs: [note], total: 1 },
  });
  const button = await screen.findByRole('button', { name: 'Annotate in alice/annotations' });
  expect(screen.queryByRole('button', { name: 'Annotate the next one' })).not.toBeInTheDocument();
  usePrefsStore.setState({ annotationDrawInto: {} });
  fireEvent.click(button);
  await waitFor(() => expect(window.location.pathname).toBe('/p/inputs'));
  expect(usePrefsStore.getState().annotationDrawInto.p).toBe('own');
});

test('when they cannot be counted, the annotations are there all the same', async () => {
  let fails = true;
  renderPage('', { '/api/v1/annotations/summary': () => fails ? [404, { error: 'down' }] : [200, summary] });
  expect(await tile('car, box on 1.jpg')).toBeInTheDocument();
  expect(await screen.findByText(/Could not count/)).toBeInTheDocument();
  fails = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('region', { name: 'Labels' })).toBeInTheDocument();
  expect(screen.queryByText(/Could not count/)).not.toBeInTheDocument();
});

test('what is not saved yet is said once the viewer is closed', async () => {
  renderPage();
  await tile('car, box on 1.jpg');
  act(() => useUnsavedStore.setState({ waiting: 2, why: 'The server does not answer.' }));
  expect(screen.getByRole('status')).toHaveTextContent('2 changes not saved yet: The server does not answer. Trying again…');
  act(() => useUnsavedStore.setState({ waiting: 0 }));
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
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
  expect(screen.getByText('2 annotations selected')).toBeInTheDocument();
  fireEvent.keyDown(first, { key: 'Escape' });
  expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
});

test('those selected, to a collection: the focus comes back to the menu that opened the dialog', async () => {
  renderPage();
  for (const one of [await tile('car, box on 1.jpg'), await tile('overheating, lines on a.log')]) fireEvent.click(within(one).getByRole('checkbox'));
  const bar = screen.getByRole('region', { name: 'Selection' });
  fireEvent.click(within(bar).getByRole('button', { name: 'Collection' }));
  expect((await within(await screen.findByRole('menu', { name: 'Collection' })).findAllByRole('menuitem')).map(item => item.textContent)).toEqual(['Save as collection…', 'Add to collection…']);
  // they are on two inputs
  expect(within(bar).queryByRole('link', { name: 'Open in Inputs' })).not.toBeInTheDocument();
  const item = screen.getByRole('menuitem', { name: 'Save as collection…' });
  act(() => item.focus());
  fireEvent.click(item);
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(within(bar).getByRole('button', { name: 'Collection' })).toHaveFocus());
});

describe('copied to a set', () => {
  const mine = { ...truth, id: 5, public_id: 'mineminemineminem', name: 'alice/keep', description: '' };
  const shared = { ...truth, id: 6, public_id: 'sharedsharedshar', name: 'labels/shared', mine: false, created_by: bob, editors: 'everyone' };
  const theirs = { ...truth, id: 7, public_id: 'theirstheirsthei', name: 'bob/only', mine: false, can_edit: false, created_by: bob };
  const whole = annotation(4, { labels: ['good'], label: 'good', region: null, input: note });
  // from bob's set, that alice doesn't edit
  const from_theirs = [three[0], three[2], whole].map(a => ({ ...a, set_id: 7, can_edit: false, created_by: bob }));
  // `refuses(body)`: the copies that the server refuses
  const serve = ({ refuses = () => false, sets = [theirs, shared, mine], queryClient } = {}) => {
    const made = [], deleted = [];
    renderPage('', {
      '/api/v1/annotations?': { annotations: from_theirs, sets: [theirs], total: 3 },
      '/api/v1/annotation-sets': (url, options) => {
        if (options?.method !== 'POST') return [200, { sets, can_create: true, own_set_name: 'alice/annotations' }];
        sets = [...sets, { ...mine, id: 9, public_id: 'newnewnewnewnewn', name: JSON.parse(options.body).name }];
        return [201, sets.at(-1)];
      },
      '/api/v1/inputs/': (url, options) => {
        if (options?.method !== 'POST') return [200, { annotations: [], sets: [] }];
        const body = JSON.parse(options.body);
        if (refuses(body)) return [413, { error: 'Too many annotations' }];
        made.push({ url: url.split('?')[0], ...body });
        const set_id = Number(body.set) || 8;
        return [201, { ...annotation(100 + made.length), ...body, set_id, set_public_id: `set${set_id}`, created_by: alice }];
      },
      '/api/v1/annotations/': (url, options) => {
        if (options?.method === 'DELETE') deleted.push(url);
        return [200, { ...annotation(101), deleted_at: '2026-01-28T10:00:00Z' }];
      },
      '/api/v1/annotations/summary': summary,
    }, alice, { queryClient });
    return { made, deleted };
  };
  // {input id: the annotations that the viewer listed an hour ago}
  const serve_with_cache = known => {
    const queryClient = makeQueryClient();
    for (const [id, annotations] of Object.entries(known)) queryClient.setQueryData(inputAnnotationsKey(id, 'p'), { annotations, groups: [] }, { updatedAt: Date.now() - 3600 * 1000 });
    serve({ queryClient });
    return queryClient;
  };
  const select = async (...names) => {
    for (const name of names) fireEvent.click(within(await tile(name)).getByRole('checkbox'));
    fireEvent.click(within(screen.getByRole('region', { name: 'Selection' })).getByRole('button', { name: 'Copy to' }));
    return within(await screen.findByRole('menu', { name: 'Copy to' }));
  };
  const all = ['car, box on 1.jpg', 'overheating, lines on a.log', 'good, whole input on a.log, by Bob B'];
  // the message, with its link, and `undo`
  const toast = async text => {
    const { message, action } = await waitFor(() => {
      const last = vi.mocked(toaster.show).mock.calls.at(-1)[0];
      expect(render(<p>{last.message}</p>).container).toHaveTextContent(text);
      return last;
    });
    return { link: within(render(<p>{message}</p>).container).queryByRole('link'), undo: action?.onClick };
  };

  test('every kind, in a set they edit: the message leads to it, and undoes it', async () => {
    const { made, deleted } = serve();
    const menu = await select(...all);
    // as in the viewer: their own set, made with the first copy, then theirs. Not those they can't edit
    expect(menu.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['alice/annotationsnew', 'alice/keep', 'labels/sharedby Bob B', 'New set…']);
    fireEvent.click(menu.getByRole('menuitem', { name: /alice\/keep/ }));
    const said = await toast('Copied 3 annotations to alice/keep');
    expect(made.map(body => [body.url, body.region && (body.region.type ?? 'bbox'), body.labels])).toEqual([
      ['/api/v1/inputs/10/annotations', 'bbox', ['car']], ['/api/v1/inputs/11/annotations', 'lines', ['overheating']], ['/api/v1/inputs/11/annotations', null, ['good']],
    ]);
    expect(made[0].attributes.copied_from).toEqual({ id: three[0].public_id, set: 'bob/only', by: 'Bob B' });
    await act(async () => { await said.undo(); });
    expect(deleted).toHaveLength(3);
    expect(said.link).toHaveAttribute('href', `/p/annotations?set=${mine.public_id}`);
    fireEvent.click(said.link);
    await waitFor(() => expect(params().get('set')).toBe(mine.public_id));
  });

  test('the originals stay, also when the image was opened before they were made', async () => {
    const queryClient = serve_with_cache({ 10: [] });
    const menu = await select('car, box on 1.jpg');
    fireEvent.click(menu.getByRole('menuitem', { name: /alice\/keep/ }));
    await toast('Copied 1 region to alice/keep');
    // bug: the copy, added to what the viewer knew of the image, made that list look newer than the gallery's
    expect(queryClient.getQueryData(inputAnnotationsKey(10, 'p')).annotations).toHaveLength(1);
    expect(screen.queryByText('deleted')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Selection' })).toBeInTheDocument();
  });

  test('those that could not be are said', async () => {
    serve({ refuses: body => body.region?.type === 'lines' });
    const menu = await select(...all);
    fireEvent.click(menu.getByRole('menuitem', { name: /labels\/shared/ }));
    const said = await toast('Copied 2 annotations to labels/shared. Not the other 1: Too many annotations');
    expect(said.link).toHaveTextContent('labels/shared');
  });

  test('without a set of their own: the server makes it', async () => {
    const { made } = serve({ sets: [theirs] });
    const menu = await select('car, box on 1.jpg');
    fireEvent.click(menu.getByRole('menuitem', { name: /alice\/annotations/ }));
    const said = await toast('Copied 1 region to alice/annotations');
    expect(said.link).toHaveAttribute('href', '/p/annotations?set=set8');
    expect(made[0].set).toBeUndefined();
  });

  test('to a new set', async () => {
    const { made } = serve();
    const menu = await select('car, box on 1.jpg');
    fireEvent.click(menu.getByRole('menuitem', { name: 'New set…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New set of annotations' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'alice/good-ones' } });
    fireEvent.click(dialog.getByRole('button', { name: /Create/ }));
    await toast('Copied 1 region to alice/good-ones');
    expect(String(made[0].set)).toBe('9');
  });
});

test('people who disagree on a file: whose opinion each is, side by side', async () => {
  const says = (id, who, labels) => annotation(id, { region: null, labels, input: note, created_by: who, group_count: 2 });
  const calls = renderPage('', {
    '/api/v1/annotations/summary': { ...summary, disagreements: { count: 2, inputs: 1 } },
    '/api/v1/annotations?': url => [200, url.includes('disagree=1') ? { annotations: [says(5, bob, ['good']), says(6, truth.created_by, ['bad'])], sets: [truth], total: 2 } : { annotations: three, sets: [truth], total: 3 }],
  });
  fireEvent.click(await screen.findByRole('button', { name: 'People disagree 2' }));
  expect(await tile('good, whole input on a.log, by Bob B')).toHaveTextContent('Bob B');
  expect(await tile('bad, whole input on a.log, by Alice A')).toHaveTextContent('Alice A');
  expect(params().get('disagree')).toBe('1');
  expect(calls.some(url => url.startsWith('/api/v1/annotations?') && url.includes('disagree=1') && url.includes('group_by=input'))).toBe(true);
  expect(within(screen.getByRole('combobox', { name: 'Group' })).queryByRole('option', { name: 'Not grouped' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
  await waitFor(() => expect(params().get('disagree')).toBe(null));
});

test('texts are not cut out of anything: no whole image to show', async () => {
  renderPage('', { '/api/v1/annotations/summary': { ...summary, types: [{ type: 'lines', count: 1 }] }, '/api/v1/annotations?': { annotations: [three[2]], sets: [truth], total: 3 } });
  await tile('overheating, lines on a.log');
  expect(screen.queryByRole('switch', { name: 'Whole image' })).not.toBeInTheDocument();
});

test('nobody disagrees: nothing to filter by', async () => {
  renderPage('', { '/api/v1/annotations/summary': { ...summary, disagreements: { count: 0, inputs: 0 } } });
  await screen.findByRole('region', { name: 'People' });
  expect(screen.queryByRole('button', { name: /People disagree/ })).not.toBeInTheDocument();
});

describe('what is left to annotate', () => {
  const next = { ...note, id: 12, public_id: 'nextnextnextnext', path: 'logs/b.log' };
  const texts = { ...summary, coverage: { annotated: 6, of: 13, all_inputs: 41, kinds: ['text'] } };
  test('in a set of texts, texts: or everything', async () => {
    const calls = renderPage(`?set=${truth.public_id}`, {
      '/api/v1/annotations/summary': url => [200, url.includes('coverage=all') ? { ...texts, coverage: { annotated: 6, of: 41, all_inputs: 41, kinds: [] } } : texts], '/api/v1/inputs?': { inputs: [next], total: 7 },
    });
    expect(await screen.findByRole('link', { name: '6 of 13 texts annotated' })).toHaveAttribute('href', `/p/inputs?annotation_set=${truth.public_id}&kind=text`);
    fireEvent.click(screen.getByRole('button', { name: 'Count all 41 inputs' }));
    expect(await screen.findByRole('link', { name: '6 of 41 inputs annotated' })).toBeInTheDocument();
    expect(params().get('coverage')).toBe('all');
    fireEvent.click(screen.getByRole('button', { name: 'Only its kinds of files' }));
    await screen.findByRole('link', { name: '6 of 13 texts annotated' });
    fireEvent.click(screen.getByRole('button', { name: 'Annotate the next one' }));
    await waitFor(() => expect(window.location.pathname).toBe('/p/inputs'));
    expect(params().get('kind')).toBe('text');
    expect(params().get('input')).toBe('logs/b.log');
    const asked = new URLSearchParams(calls.find(url => url.startsWith('/api/v1/inputs?')).split('?')[1]);
    expect([asked.get('kind'), asked.get('without_annotations'), asked.get('annotation_set')]).toEqual(['text', '1', truth.public_id]);
  });
  test('in a collection, its inputs, on its page', async () => {
    renderPage(`?set=${truth.public_id}&collection=nightnightnightn`, {
      '/api/v1/annotations/summary': { ...summary, coverage: { annotated: 9, of: 10, all_inputs: 10, kinds: [] } }, '/api/v1/collections/nightnightnightn/inputs': { inputs: [next], total: 1 },
    });
    const there = `/p/collections/nightnightnightn?annotation_set=${truth.public_id}`;
    expect(await screen.findByRole('link', { name: '9 of 10 inputs of the collection annotated' })).toHaveAttribute('href', there);
    expect(screen.getByRole('link', { name: '1 without any' })).toHaveAttribute('href', `${there}&without_annotations=1`);
    fireEvent.click(screen.getByRole('button', { name: 'Annotate the next one' }));
    await waitFor(() => expect(window.location.pathname).toBe('/p/collections/nightnightnightn'));
    expect(params().get('input')).toBe('logs/b.log');
  });
  test('annotated inputs that are not counted are said', async () => {
    renderPage('', { '/api/v1/annotations/summary': { ...summary, unlisted: { count: 1, missing_files: 1 } } });
    expect(await screen.findByText('and 1 whose file is missing')).toBeInTheDocument();
  });
});

test('the labels that a set declares are there before anyone gave them, and are its keys', async () => {
  const declared = { ...truth, labels: ['car', 'bus', 'truck'] };
  renderPage(`?set=${truth.public_id}`, { '/api/v1/annotations/summary': { ...summary, sets: [declared] } });
  const labels = await screen.findByRole('region', { name: 'Labels' });
  expect(within(labels).getAllByRole('button', { name: /\d$/ }).map(button => button.textContent)).toEqual(['car 1', 'overheating 1', 'bus 0', 'truck 0', 'No label 1']);
});

test('what people corrected stays with its counts, until they refresh the list', async () => {
  let corrected = false;
  const one = { ...summary, total: 1, inputs: 1 };
  renderPage('?label=car', {
    '/api/v1/annotations/summary': () => [200, corrected ? { ...one, total: 0, inputs: 0, people: [], types: [] } : one],
    '/api/v1/annotations?': () => [200, corrected ? { annotations: [], sets: [], total: 0 } : { annotations: [three[0]], sets: [truth], total: 1 }],
    '/api/v1/annotations/': () => { corrected = true; return [200, { ...three[0], labels: ['bus'], version: 2 }]; },
  });
  fireEvent.click(within(await tile('car, box on 1.jpg')).getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Labels…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Labels of 1 region' }));
  fireEvent.click(dialog.getByRole('radio', { name: 'Add or remove some' }));
  fireEvent.change(dialog.getByLabelText('Add to all of them'), { target: { value: 'bus' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Change the labels' }));
  const refresh = await screen.findByRole('button', { name: "1 here doesn't match anymore: refresh the list" });
  expect(screen.getByText('1 annotation')).toBeInTheDocument();
  expect(screen.queryByText(/No annotation matches/)).not.toBeInTheDocument();
  fireEvent.click(refresh);
  expect(await screen.findByRole('heading', { name: 'No annotation matches' })).toBeInTheDocument();
});

describe('selecting them all', () => {
  const many = Array.from({ length: 70 }, (_, i) => annotation(100 + i, { labels: [`car ${i}`] }));
  const pages = {
    '/api/v1/annotations/summary': { ...summary, total: 70 },
    '/api/v1/annotations?': url => {
      const asked = new URLSearchParams(url.split('?')[1]), from = Number(asked.get('offset') ?? 0);
      return [200, { annotations: many.slice(from, from + Number(asked.get('limit'))), sets: [truth], total: from ? null : 70 }];
    },
  };
  const checkbox = async () => within(await tile('car 0, box on 1.jpg')).getByRole('checkbox');

  test('those not loaded yet too, from the bar', async () => {
    const calls = renderPage('', pages);
    fireEvent.click(await checkbox());
    fireEvent.click(screen.getByRole('button', { name: 'Select all 70' }));
    expect(await screen.findByText('70 annotations selected')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Select all 70' })).not.toBeInTheDocument();
    // counted once
    expect(calls.filter(url => url.includes('offset=') && url.includes('total=0'))).toHaveLength(1);
  });

  test('with the keyboard, when the focus is on a checkbox', async () => {
    renderPage('', pages);
    const box = await checkbox();
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: 'a', ctrlKey: true });
    expect(await screen.findByText('70 annotations selected')).toBeInTheDocument();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
    // nor with other filters
    fireEvent.click(box);
    act(() => history.push('/p/annotations?label=car'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument());
  });
});

test('Ctrl+Z undoes what was done to those selected, Ctrl+Shift+Z does it again', async () => {
  const done = [];
  renderPage('', { '/api/v1/annotations/1': (url, options) => {
    done.push(options.method === 'DELETE' ? 'deleted' : 'restored');
    return [200, { ...three[0], version: 1 + done.length }];
  } });
  fireEvent.click(within(await tile('car, box on 1.jpg')).getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Deleted 1 region' }), expect.anything()));
  expect(screen.getByText('deleted')).toBeInTheDocument();
  // text people type has its own
  fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search annotations' }), { key: 'z', ctrlKey: true });
  expect(done).toEqual(['deleted']);
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
  await waitFor(() => expect(screen.queryByText('deleted')).not.toBeInTheDocument());
  await waitFor(() => expect(done).toEqual(['deleted', 'restored']));
  // back, and selected as it was
  expect(screen.getByRole('region', { name: 'Selection' })).toHaveTextContent('1 annotation selected');
  fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true, shiftKey: true });
  await waitFor(() => expect(done).toEqual(['deleted', 'restored', 'deleted']));
  // one that is deleted isn't selected
  expect(screen.queryByRole('region', { name: 'Selection' })).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('grid', { name: 'Annotations' }), { key: 'a', ctrlKey: true });
  expect(await screen.findByText('2 annotations selected')).toBeInTheDocument();
  expect(screen.getAllByRole('gridcell').map(cell => cell.getAttribute('aria-selected'))).toEqual(['false', 'true', 'true']);
});

describe('the next pages', () => {
  // what the server has: {labels}, by id. `answers`: what it says instead
  const list = (count, label = () => 'car') => Array.from({ length: count }, (_, i) => annotation(1000 - i, { labels: [label(i)] }));
  const by_use = rows => {
    const count = label => rows.filter(a => a.labels[0] === label).length;
    return [...rows].sort((a, b) => count(b.labels[0]) - count(a.labels[0]) || a.labels[0].localeCompare(b.labels[0])).map(a => ({ ...a, group_count: count(a.labels[0]) }));
  };
  // `from`: where people scrolled to
  const load = async (query, matching, from = null) => {
    const calls = [];
    vi.stubGlobal('fetch', vi.fn(async url => {
      const asked = new URLSearchParams(url.split('?')[1]), from = Number(asked.get('offset')), rows = matching();
      calls.push([from, Number(asked.get('limit'))]);
      if (calls.length > 50) throw new Error('It asks without end');
      return new Response(JSON.stringify({ annotations: rows.slice(from, from + Number(asked.get('limit'))), sets: [], total: asked.get('total') === '0' ? null : rows.length }), { headers: { 'Content-Type': 'application/json' } });
    }));
    const pages = new InfiniteQueryObserver(makeQueryClient(), { ...annotationsQuery('p', filters_from_query(query), view_from_query(query)), ...(from === null ? {} : { initialPageParam: { from } }) });
    await pages.refetch();
    return {
      calls,
      next: () => pages.fetchNextPage(),
      previous: () => pages.fetchPreviousPage(),
      all: async () => { while (pages.getCurrentResult().hasNextPage) await pages.fetchNextPage({ throwOnError: true }); },
      loaded: () => pages.getCurrentResult().data.pages.flatMap(page => page.annotations.map(a => a.id)),
    };
  };
  const change = (rows, labels) => { for (const a of rows) Object.assign(a, { labels, version: a.version + 1 }); };
  const checked = (loaded, rows) => ({ twice: loaded.length - new Set(loaded).size, never: rows.filter(a => !loaded.includes(a.id)).length });
  const all_once = { twice: 0, never: 0 };

  test('nothing changed: each is asked once', async () => {
    const rows = list(150);
    const { all, loaded, calls } = await load({}, () => rows);
    await all();
    expect(checked(loaded(), rows)).toEqual(all_once);
    expect(calls).toEqual([[0, 60], [59, 61], [119, 121]]);
  });

  test.each([60, 30, 1])('%i of those loaded do not match anymore: none of the others is skipped', async changed => {
    const rows = list(400);
    const { all, next, loaded } = await load({ label: ['car'] }, () => rows.filter(a => a.labels.includes('car')));
    await next();
    change(rows.slice(0, changed), ['truck']);
    await all();
    expect(checked(loaded(), rows)).toEqual(all_once);
  });

  test('others delete some, and add some', async () => {
    let rows = list(300);
    const { all, next, loaded } = await load({}, () => rows);
    await next();
    rows = rows.slice(90);
    await next();
    rows = [...list(70).map(a => ({ ...a, id: a.id + 1000 })), ...rows];
    await all();
    expect(checked(loaded(), rows.filter(a => a.id <= 1000))).toEqual(all_once);
  });

  test('by label, when another label becomes the most used', async () => {
    const rows = list(300, i => i < 110 ? 'a' : i < 210 ? 'b' : 'c');
    const { all, next, loaded } = await load({ group: 'label' }, () => by_use(rows));
    await next();
    await next();
    change(rows.slice(0, 60), ['c']);
    await all();
    expect(checked(loaded(), rows)).toEqual(all_once);
  });

  test('by label, when the last one loaded got another', async () => {
    const rows = list(500, i => i < 300 ? 'a' : 'b');
    const { all, next, loaded } = await load({ group: 'label' }, () => by_use(rows));
    await next();
    await next();
    change([rows.find(a => a.id === loaded().at(-1))], ['b']);
    await all();
    expect(checked(loaded(), rows)).toEqual(all_once);
  });

  // the second: what comes before the last one loaded isn't the same, but it's in the same place
  test.each([[100, [[0, 100, 'c']]], [50, [[0, 50, 'd'], [119, 120, 'c']]]])('in the order of labels, those loaded went after the next ones, %i (bug: it asked without end)', async (between, changes) => {
    const rows = list(400, i => i < 120 ? 'a' : i < 120 + between ? 'b' : 'd');
    const { all, next, loaded } = await load({ sort: 'label' }, () => rows.toSorted((a, b) => a.labels[0].localeCompare(b.labels[0]) || b.id - a.id));
    await next();
    for (const [from, to, label] of changes) change(rows.slice(from, to), [label]);
    await all();
    expect(checked(loaded(), rows)).toEqual(all_once);
  });

  test('those before where people scrolled to, when one of those loaded went there', async () => {
    const rows = list(600, i => i < 250 ? 'a' : 'c');
    const { previous, loaded } = await load({ sort: 'label' }, () => rows.toSorted((a, b) => a.labels[0].localeCompare(b.labels[0]) || b.id - a.id), 300);
    change([rows[400]], ['b']);
    await previous();
    expect(loaded()).toEqual(rows.slice(240, 500).map(a => a.id));
  });

  test('more were added since they were counted: the list goes on after that many, as people go', async () => {
    let rows = list(70);
    const asked = [];
    renderPage('', {
      '/api/v1/annotations/summary': { ...summary, total: 70 },
      '/api/v1/annotations?': url => {
        const params = new URLSearchParams(url.split('?')[1]), from = Number(params.get('offset')), limit = Number(params.get('limit'));
        asked.push([from, limit]);
        return [200, { annotations: rows.slice(from, from + limit), sets: [truth], total: from ? null : rows.length }];
      },
    });
    fireEvent.click(within((await screen.findAllByRole('gridcell', { name: /^car/ }))[0]).getByRole('checkbox'));
    rows = list(200);
    fireEvent.click(screen.getByRole('button', { name: 'Select all 70' }));
    // those loaded, and at least another: it loads when people get there, not before
    await waitFor(() => expect(screen.getByRole('grid', { name: 'Annotations' })).toHaveAttribute('aria-rowcount', '121'));
    expect(asked).toEqual([[0, 60], [59, 61]]);
  });

  test('one that fails is not asked again until people say so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let fails = true;
    const many = list(70);
    const asked = { first: 0, next: 0 };
    renderPage('', {
      '/api/v1/annotations/summary': { ...summary, total: 70 },
      '/api/v1/annotations?': url => {
        const params = new URLSearchParams(url.split('?')[1]), from = Number(params.get('offset'));
        asked[from ? 'next' : 'first']++;
        return from && fails ? [404, { error: 'This set is gone' }] : [200, { annotations: many.slice(from, from + 61), sets: [truth], total: from ? null : 70 }];
      },
    });
    fireEvent.click(within((await screen.findAllByRole('gridcell', { name: /^car/ }))[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Select all 70' }));
    expect(await screen.findByText(/Could not load the next annotations: This set is gone/)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(asked.next).toBe(1);
    fails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Could not load/)).not.toBeInTheDocument());
    expect(asked).toEqual({ first: 1, next: 2 });
  });
});

describe('sets that have nothing yet', () => {
  const empty = { ...truth, id: 8, public_id: 'emptyemptyemptye', name: 'alice/coins', description: '', count: undefined };
  const of_bob = { ...empty, id: 9, public_id: 'bobsbobsbobsbobs', name: 'bob/coins', mine: false, created_by: bob };
  const sets = { '/api/v1/annotation-sets': { sets: [truth, empty, of_bob], can_create: true } };

  test('are listed when they are people\'s own, until something else is filtered by', async () => {
    renderPage('', sets);
    const listed = await screen.findByRole('region', { name: 'Sets' });
    expect(await within(listed).findByRole('button', { name: 'alice/coins 0' })).toBeInTheDocument();
    expect(within(listed).queryByRole('button', { name: /bob\/coins/ })).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('region', { name: 'Labels' })).getByRole('button', { name: 'car 1' }));
    await waitFor(() => expect(within(listed).queryByRole('button', { name: /alice\/coins/ })).not.toBeInTheDocument());
  });

  test('a new one opens', async () => {
    const known = [truth];
    renderPage('', { ...sets, '/api/v1/annotation-sets': (url, options) => {
      if (options?.method === 'POST') known.push(empty);
      return [200, options?.method === 'POST' ? empty : { sets: known, can_create: true }];
    },
      '/api/v1/annotations?': url => [200, url.includes('sets=') ? { annotations: [], sets: [], total: 0 } : { annotations: three, sets: [truth], total: 3 }],
      '/api/v1/annotations/summary': url => [200, url.includes('sets=') ? { ...nothing, sets: [truth] } : summary] });
    fireEvent.click(await screen.findByRole('button', { name: 'New set…' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'New set of annotations' }));
    fireEvent.change(dialog.getByLabelText('Name'), { target: { value: 'alice/coins' } });
    fireEvent.click(dialog.getByRole('button', { name: /Create/ }));
    await waitFor(() => expect(params().get('set')).toBe(empty.public_id));
    expect(await screen.findByText('Nothing in alice/coins yet')).toBeInTheDocument();
  });
});

describe('where people were annotating', () => {
  const left = { '/api/v1/inputs?': url => [200, url.includes('facets=folders') ? { inputs: [], total: url.includes('q=belt') ? 13 : 6 } : { inputs: [{ ...street, id: 12, public_id: 'nextnextnextnext' }], total: null }] };
  const annotate_from = path => {
    history.replace(path);
    note_annotated_from(alice.user_id, 'p', truth);
  };
  afterEach(() => useAnnotatedFrom.setState({ users: {} }));

  test('they go on with these, in their order', async () => {
    annotate_from('/p/inputs?q=belt&sort=path&input=xxx&annotation=yyy&without_annotations=1');
    const calls = renderPage(`?set=${truth.public_id}`, left);
    expect(screen.queryByRole('button', { name: /^Continue in/ })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Continue in belt (13 left)' }));
    await waitFor(() => expect(window.location.pathname).toBe('/p/inputs'));
    expect(Object.fromEntries(params())).toMatchObject({ q: 'belt', sort: 'path', annotation_set: truth.public_id, without_annotations: '1', input: 'street/1.jpg' });
    expect(params().has('annotation')).toBe(false);
    expect(calls.some(url => url.startsWith('/api/v1/inputs?') && ['q=belt', 'sort=path', 'without_annotations=1', `annotation_set=${truth.public_id}`].every(part => url.includes(part)))).toBe(true);
  });

  test('all the inputs, in an order: the next one is in this order', async () => {
    annotate_from('/p/inputs?sort=path');
    const calls = renderPage(`?set=${truth.public_id}`, left);
    fireEvent.click(await screen.findByRole('button', { name: 'Annotate the next one' }));
    await waitFor(() => expect(params().get('sort')).toBe('path'));
    expect(calls.some(url => url.startsWith('/api/v1/inputs?') && url.includes('sort=path') && url.includes('without_annotations=1'))).toBe(true);
    expect(screen.queryByRole('button', { name: /^Continue in/ })).not.toBeInTheDocument();
  });

  test('someone else, in the same browser, has their own', async () => {
    annotate_from('/p/inputs?q=belt');
    renderPage(`?set=${truth.public_id}`, left, { ...alice, user_id: 2, user_name: 'bob' });
    await screen.findByRole('button', { name: 'Annotate the next one' });
    expect(annotated_from(useAnnotatedFrom.getState().users, 2, 'p', truth)).toBeNull();
    expect(annotated_from(useAnnotatedFrom.getState().users, 1, 'p', truth).name).toBe('belt');
    expect(screen.queryByRole('button', { name: /^Continue in/ })).not.toBeInTheDocument();
  });

  test('not from other pages', () => {
    annotate_from('/p/collections/1?q=belt');
    expect(useAnnotatedFrom.getState().users).toEqual({});
  });
});

test('Use it has the labels filtered by, and where the inputs are when batches look elsewhere', async () => {
  const served = database => ({
    '/api/v1/inputs?': { inputs: [street], total: null },
    '/api/v1/project?': { qatools_config: { inputs: { database: { linux: database, windows: 'D:\\data' } } } },
  });
  const calls = renderPage(`?set=${truth.public_id}&label=car&label=${encodeURIComponent('no: 1')}&type=bbox`, served('/mnt/others'));
  fireEvent.click(await screen.findByRole('button', { name: 'Use it' }));
  expect(await screen.findByText(code(/road-users:\n {2}database: \/data\n {2}inputs: \[street\/\*\.jpg\]\n[^]* {4}sets: labels\/road-users\n {4}labels: \[car, "no: 1"\]/))).toBeInTheDocument();
  expect(screen.getByText(code(/labels=\["car", "no: 1"\],\n[^]*item\.annotation\["labels"\]/))).toBeInTheDocument();
  expect(screen.getByText('They use the set and the labels, not the other filters.')).toBeInTheDocument();
  expect(calls.some(url => url.startsWith('/api/v1/inputs?') && url.includes('label=car'))).toBe(true);
});

test('where batches look for their inputs without saying it', () => {
  const config = database => ({ inputs: { database } });
  expect(is_default_database(config({ linux: '/data/', windows: 'D:\\data' }), '/data')).toBe(true);
  expect(is_default_database(config('/data'), '/other')).toBe(false);
  expect(is_default_database({ inputs: { type: 'raw', raw: { database: '/raw' }, database: '/data' } }, '/raw')).toBe(true);
  expect(is_default_database({}, '/')).toBe(true);
});

test('Shift and a click on a checkbox select up to it', async () => {
  renderPage();
  fireEvent.click(within(await tile('car, box on 1.jpg')).getByRole('checkbox'));
  fireEvent.click(within(await tile('overheating, lines on a.log')).getByRole('checkbox'), { shiftKey: true });
  await waitFor(() => expect(screen.getAllByRole('gridcell', { selected: true })).toHaveLength(3));
});

test('lines that were marked without quoting them are read in the file, else said', async () => {
  const lines = (id, first_line) => annotation(id, { labels: ['odd'], label: 'odd', region: { type: 'lines', first_line, last_line: first_line + 1 }, input: { ...note, url: '/s/data/a.log' } });
  renderPage('', { '/api/v1/annotations?': { annotations: [lines(7, 2), lines(8, 3000)], sets: [truth], total: 2 } });
  const answers = fetch.getMockImplementation();
  let read = 0;
  fetch.mockImplementation(async (url, options) => {
    if (!String(url).startsWith('/s/data/')) return answers(url, options);
    read++;
    return new Response('one\ntwo\nthree\nfour\n', { status: 206 });
  });
  expect(await screen.findByText('three')).toBeInTheDocument();
  expect(screen.queryByText('four')).not.toBeInTheDocument();
  expect(screen.getAllByText('lines 3000–3001')).toHaveLength(2);
  expect(read).toBe(1);
});

test('labels added to the ones selected have', async () => {
  const sent = [];
  renderPage('', { '/api/v1/annotations/': (url, options) => { sent.push(JSON.parse(options.body)); return [200, { ...three[0], version: 2 }]; }, '/api/v1/annotations/summary': summary });
  fireEvent.click(within(await tile('car, box on 1.jpg')).getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Labels…' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Labels of 1 region' }));
  fireEvent.click(dialog.getByRole('radio', { name: 'Add or remove some' }));
  fireEvent.change(dialog.getByLabelText('Add to all of them'), { target: { value: 'night' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Change the labels' }));
  await waitFor(() => expect(sent[0]).toMatchObject({ labels: ['car', 'night'] }));
});

test('one opens over the page, then the next, and closing leaves the filters', async () => {
  renderPage('?label=car&sort=oldest');
  fireEvent.click(await tile('car, box on 1.jpg'));
  expect(await screen.findByRole('dialog', { name: '1.jpg, 1 of 3' })).toBeInTheDocument();
  expect(params().get('annotation')).toBe(three[0].public_id);
  fireEvent.click(screen.getByRole('button', { name: 'Next annotation' }));
  await waitFor(() => expect(params().get('annotation')).toBe(three[1].public_id));
  // back to the page's step: it leaves none
  const go = vi.spyOn(window.history, 'go');
  fireEvent.click(screen.getByRole('button', { name: 'Close the viewer' }));
  await waitFor(() => expect(window.location.search).toBe('?label=car&sort=oldest'));
  expect(go.mock.calls).toEqual([[-1]]);
  go.mockRestore();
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
  // names can have spaces
  expect(import_command('my group/p', 'night runs')).toMatch(/^qa annotations import 'night runs' labels\.json .* --project 'my group\/p'$/);
});

test('the server fails: it says so', async () => {
  renderPage('', { '/api/v1/annotations?': () => [403, { error: 'You cannot see this project.' }], '/api/v1/annotations/summary': () => [403, { error: 'You cannot see this project.' }] });
  expect(await screen.findByText(/You cannot see this project/)).toBeInTheDocument();
});

describe('the address', () => {
  test('filters, from the query', () => {
    const filters = filters_from_query({ set: 'a,b', label: ['x', 'y'], type: ['bbox', 'nope'], week: '2026-13', unlabeled: '1', collection: '7' });
    expect(filters).toMatchObject({ sets: ['a', 'b'], labels: ['x', 'y'], types: ['bbox'], week: '', unlabeled: true });
    expect(count_filters(filters)).toBe(7);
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
