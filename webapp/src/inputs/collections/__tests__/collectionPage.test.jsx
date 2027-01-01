/**
 * A collection's page: what isn't saved when people leave, its links, what its panels count while it's filtered, what ran on it, and selecting
 * from it. The rest of the page: ../../__tests__/collectionPages.test.jsx and collectionRegions.test.jsx.
 * Run with: cd webapp && npm test -- collectionPage
 */
import { screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { unstable_HistoryRouter as HistoryRouter } from 'react-router';

import { userQuery } from '../../../api/queries';
import { usePersonStore } from '../../../hooks/person';
import { RouteMatch, history } from '../../../routing/router';
import { route_paths } from '../../../routing/route_paths';
import { renderWithProviders } from '../../../test-utils';
import { copyLink } from '../../../utils/clipboard';
import { AddToCollectionDialog } from '../../CollectionDialogs';
import CollectionPage from '../../CollectionPage';
import CollectionsPage from '../../CollectionsPage';
import { draftOf } from '../draft';
import { AddingTo } from '../Unsaved';
import { summary } from './answers';
import '../../__tests__/viewerCode';

vi.mock('../../../utils/clipboard', async original => ({ ...await original(), copyLink: vi.fn() }));
vi.mock('../../InputImage', () => ({ default: () => null }));

const alice = { is_logged: true, user_id: 1, user_name: 'alice', full_name: 'Alice A' };
const input = id => ({ id, database: '/data', path: `night/${id}.png`, name: `${id}.png`, folder: 'night', full_path: `/data/night/${id}.png`, runs: 1 });
const inputs = [1, 2, 3].map(input);
const collection = (fields = {}) => ({ id: 7, project: 'p', name: 'night/hard', description: '', latest_version: 2, size: 3, shared: true, mine: true, can_edit: true, favorite: false, pinned_for: [], archived: false, updated_at: '2026-11-02T10:00:00Z', ...fields });
const versions = [{ version: 2, size: 3, added: 1, removed: 0 }, { version: 1, size: 2 }];
const scenes = counts => [{ key: 'scene', type: 'text', count: 3, distinct: Object.keys(counts).length, values: Object.entries(counts).map(([value, count]) => ({ value, count })) }];

const stub = (answers = {}, statuses = {}) => {
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: init.body ? JSON.parse(init.body) : undefined });
    const all = {
      'GET /api/v1/collections/7/summary': url => summary({ metadata: scenes(url.includes('scene') ? { night: 2 } : { indoor: 1, night: 2 }) }),
      'GET /api/v1/collections/7/batches': { batches: [], next: null },
      'GET /api/v1/collections/7/changed-regions': { total: 0, counts: {}, regions: [] },
      'GET /api/v1/collections/7/inputs': url => url.includes('scene') ? { inputs: inputs.slice(0, 2), total: 2 } : { inputs, total: 3 },
      'GET /api/v1/collections/7': { ...collection(), version: versions[0], versions },
      'GET /api/v1/collections': { collections: [collection()], can_create: true, can_share: true },
      'POST /api/v1/collections/7/versions': { ...collection({ latest_version: 3 }), version: { version: 3, size: 3 } },
      ...answers,
    };
    const key = Object.keys(all).sort((a, b) => b.length - a.length).find(k => `${method} ${url}`.startsWith(k));
    const answer = key ? all[key] : {};
    return new Response(JSON.stringify(typeof answer === 'function' ? answer(url) : answer), { status: statuses[key] ?? 200 });
  }));
  return calls;
};
const render = (ui = <CollectionPage/>, url = '/p/collections/7', route = 'collection') => {
  history.replace(url);
  return renderWithProviders(<HistoryRouter history={history}>
    <RouteMatch match={{ path: route_paths[route], url: url.split('?')[0], params: { project_id: 'p', collection_id: '7' } }}>{ui}</RouteMatch>
  </HistoryRouter>, { user: alice });
};
const personal = { 'GET /api/v1/collections/7': { ...collection({ shared: false }), version: versions[0], versions } };
const editing = () => screen.getByRole('region', { name: 'Editing' });
const remove_second = async () => {
  fireEvent.click(within(await screen.findByRole('gridcell', { name: '2.png' })).getByRole('checkbox'));
  fireEvent.click(within(await screen.findByRole('region', { name: 'Selection' })).getByRole('button', { name: 'Remove…' }));
  if (within(editing()).queryByRole('button', { name: 'Remove 1' })) fireEvent.click(within(editing()).getByRole('button', { name: 'Remove 1' }));
  await waitFor(() => expect(editing()).toHaveTextContent('1 to remove'));
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(copyLink).mockClear();
});

describe('what was removed and not saved', () => {
  test('leaving asks first; filtering the page does not (bug: it was lost without a word)', async () => {
    stub();
    render();
    await remove_second();
    act(() => history.push('/p/collections/7?q=night'));
    expect(history.location.search).toBe('?q=night');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    act(() => history.push('/p/inputs'));
    const asked = await screen.findByRole('alertdialog');
    expect(asked).toHaveTextContent("You removed 1 input from night / hard, and didn't save the new version.");
    expect(history.location.pathname).toBe('/p/collections/7');
    fireEvent.click(within(asked).getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(editing()).toHaveTextContent('1 to remove');
    act(() => history.push('/p/trends'));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => expect(history.location.pathname).toBe('/p/trends'));
  });

  test('removed in two times: both are, and the page shows the new version', async () => {
    const calls = stub();
    render();
    await remove_second();
    fireEvent.click(within(screen.getByRole('gridcell', { name: '3.png' })).getByRole('checkbox'));
    fireEvent.click(await within(editing()).findByRole('button', { name: 'Remove 1' }));
    expect(editing()).toHaveTextContent('2 to remove');
    fireEvent.click(within(editing()).getByRole('button', { name: 'Save version 3' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Editing' })).toBeNull());
    expect(calls.filter(c => c.method === 'POST').map(c => c.body)).toEqual([expect.objectContaining({ inputs: [1], base_version: 2, notes: 'Removed 2 inputs' })]);
  });

  test('someone removed them meanwhile: nothing to save', async () => {
    let theirs = false;
    const calls = stub({ 'GET /api/v1/collections/7/inputs': () => theirs ? { inputs: [inputs[0], inputs[2]], total: 2 } : { inputs, total: 3 } });
    render();
    await remove_second();
    theirs = true;
    fireEvent.click(within(editing()).getByRole('button', { name: 'Save version 3' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Editing' })).toBeNull());
    expect(calls.some(c => c.method === 'POST')).toBe(false);
  });

  test('Add inputs takes it along: one new version removes and adds', async () => {
    const calls = stub();
    const { unmount } = render();
    await remove_second();
    fireEvent.click(within(editing()).getByRole('button', { name: 'Add inputs' }));
    expect(`${history.location.pathname}${history.location.search}`).toBe('/p/inputs?add_to=7');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    unmount();
    const onClose = vi.fn();
    render(<AddToCollectionDialog project="p" ids={[9]} inputs={[input(9)]} isOpen onClose={onClose} initial={7}/>, '/p/inputs?add_to=7', 'inputs');
    expect(await screen.findByText(/without/)).toHaveTextContent('without the 1 input you removed');
    fireEvent.click(await screen.findByRole('button', { name: 'Save version 3' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const saved = calls.filter(c => c.method === 'POST');
    expect(saved).toHaveLength(1);
    expect(saved[0].body).toMatchObject({ inputs: [1, 3, 9], base_version: 2 });
    expect(saved[0].body.notes).toMatch(/removed 1 input/i);
    expect(draftOf(collection())).toBeFalsy();
  });

  test('the next person who signs in does not get them, nor saves them', async () => {
    const calls = stub();
    const { queryClient } = render();
    await remove_second();
    const signs_in = user => act(() => {
      // what signing out does (components/authentication/Auth.jsx)
      usePersonStore.setState({ id: '' });
      queryClient.setQueryData(userQuery.queryKey, user);
    });
    signs_in({ is_logged: true, user_id: 2, user_name: 'bob', full_name: 'Bob B' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Editing' })).toBeNull());
    expect(draftOf(collection())).toBeNull();
    act(() => history.push('/p/inputs'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(history.location.pathname).toBe('/p/inputs');
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(0);
    // the one who removed it finds it again
    signs_in(alice);
    expect(editing()).toHaveTextContent('1 to remove');
  });

  test('someone saved meanwhile: Reload shows theirs, its numbers too', async () => {
    let theirs = false;
    const calls = stub({
      'POST /api/v1/collections/7/versions': () => { theirs = true; return { error: 'stale_version', base_version: 2, latest_version: 3 }; },
      'GET /api/v1/collections/7': () => theirs ? { ...collection({ latest_version: 3 }), version: { version: 3, size: 3 }, versions: [{ version: 3, size: 3 }, ...versions] } : { ...collection(), version: versions[0], versions },
    }, { 'POST /api/v1/collections/7/versions': 409 });
    render();
    await remove_second();
    fireEvent.click(within(editing()).getByRole('button', { name: 'Save version 3' }));
    const asked = await screen.findByRole('alertdialog');
    expect(asked).toHaveTextContent('Someone saved @3 while you were editing.');
    const counted = () => calls.filter(c => c.url.startsWith('/api/v1/collections/7/summary')).length;
    const before = counted();
    fireEvent.click(within(asked).getByRole('button', { name: 'Reload' }));
    expect(await screen.findByRole('button', { name: '@3 · latest: pick another version' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Editing' })).toBeNull();
    await waitFor(() => expect(counted()).toBeGreaterThan(before));
  });

  describe('from an older version', () => {
    const older = {
      'GET /api/v1/collections/7?version=1': { ...collection(), version: versions[1], versions },
      'GET /api/v1/collections/7/inputs': url => url.includes('version=1') ? { inputs: inputs.slice(0, 2), total: 2 } : { inputs, total: 3 },
    };

    test('adding inputs says which version it starts from, and comes back to that one (bug: the latest showed, and @1 was saved over it)', async () => {
      const calls = stub(older);
      const { unmount } = render(<CollectionPage/>, '/p/collections/7?version=1');
      await remove_second();
      fireEvent.click(within(editing()).getByRole('button', { name: 'Add inputs' }));
      unmount();
      const adding = render(<AddingTo project="p" collection={collection()}/>, '/p/inputs?add_to=7', 'inputs');
      expect(screen.getByRole('link', { name: 'Back to the collection' })).toHaveAttribute('href', '/p/collections/7?version=1');
      // the latest: another version than the one edited
      act(() => history.push('/p/collections/7'));
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stay' }));
      adding.unmount();
      const onClose = vi.fn();
      render(<AddToCollectionDialog project="p" ids={[9]} inputs={[input(9)]} isOpen onClose={onClose} initial={7}/>, '/p/inputs?add_to=7', 'inputs');
      await waitFor(() => expect(screen.getByText(/without/)).toHaveTextContent("Saves night / hard@3: @1's 2 inputs, without the 1 input you removed"));
      fireEvent.click(await screen.findByRole('button', { name: 'Save version 3' }));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(calls.find(c => c.method === 'POST').body).toMatchObject({ inputs: [1, 9], base_version: 2 });
    });

    test('saving removes from that one, as a version after the latest', async () => {
      const calls = stub(older);
      render(<CollectionPage/>, '/p/collections/7?version=1');
      await remove_second();
      fireEvent.click(within(editing()).getByRole('button', { name: /^Save version 3/ }));
      await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ inputs: [1], base_version: 2 }));
    });

    test('going to the latest before removing anything edits the latest', async () => {
      const calls = stub(older);
      render(<CollectionPage/>, '/p/collections/7?version=1');
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      // selected in the older one: not in the latest
      fireEvent.click(within(await screen.findByRole('gridcell', { name: '1.png' })).getByRole('checkbox'));
      act(() => history.push('/p/collections/7'));
      await screen.findByRole('gridcell', { name: '3.png' });
      fireEvent.click(within(screen.getByRole('gridcell', { name: '2.png' })).getByRole('checkbox'));
      fireEvent.click(await within(editing()).findByRole('button', { name: 'Remove 1' }));
      fireEvent.click(within(editing()).getByRole('button', { name: 'Save version 3' }));
      await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toMatchObject({ inputs: [1, 3], base_version: 2 }));
    });
  });
});

describe('the link to it', () => {
  const copy = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Copy the link/ }));
    return vi.mocked(copyLink).mock.lastCall;
  };
  test('has the filters on screen, and says so', async () => {
    stub();
    render(<CollectionPage/>, `/p/collections/7?meta=${encodeURIComponent('{"scene":["night"]}')}`);
    const [{ url }, { message, action }] = await copy();
    expect(JSON.parse(new URL(url).searchParams.get('meta'))).toEqual({ scene: ['night'] });
    expect(message).toBe('Copied the link to the collection, with its filter: scene night');
    expect(action).toBeUndefined();
  });

  test('a personal one: others cannot open it, one click shares it', async () => {
    const calls = stub({ ...personal, 'PATCH /api/v1/collections/7': collection() });
    render();
    const [, { message, action }] = await copy();
    expect(message).toBe("Copied the link to the collection. Only you can open it: it's personal.");
    expect(action.text).toBe('Share with the project');
    await act(async () => action.onClick());
    expect(calls.find(c => c.method === 'PATCH').body).toEqual({ shared: true });
  });
});

test('filtering keeps the panels and their order, and dims what has none (bug: they moved under the pointer)', async () => {
  stub();
  render();
  const values = () => within(screen.getByRole('region', { name: 'scene' })).getAllByRole('button').map(b => b.textContent);
  await screen.findByRole('region', { name: 'scene' });
  expect(values()).toEqual(['indoor 1', 'night 2']);
  fireEvent.click(within(screen.getByRole('region', { name: 'scene' })).getByRole('button', { name: /night/ }));
  await waitFor(() => expect(values()).toEqual(['indoor 0', 'night 2']));
  expect(within(screen.getByRole('region', { name: 'scene' })).getByRole('button', { name: /indoor/ })).toBeDisabled();
  expect(await screen.findByText('2 of 3')).toBeInTheDocument();
});

test('says when the version shown never ran, and which did last', async () => {
  const batch = { id: 4, label: '@alice| hard', commit: 'abcdef12', branch: 'main', message: 'm', project: 'p', runs: 3, pending: 0, failed: 0, deleted: 0, versions: [1], user_name: null, committer_name: 'alice', last_run_at: new Date(Date.now() - 50 * 60e3).toISOString() };
  stub({ 'GET /api/v1/collections/7/batches': { batches: [batch], next: null } });
  render();
  expect(await screen.findByText('@2 has not run yet.')).toBeInTheDocument();
  expect(screen.getByText('@2 has not run yet.').parentElement).toHaveTextContent('Last: @1, 50 minutes ago.');
  // the experiment's name, not where it's stored
  expect(screen.getByRole('link', { name: /^hard/ })).toBeInTheDocument();
  expect(screen.queryByText(/@alice\|/)).toBeNull();
});

test('batches of the project behind many of other projects: a page without any is not "none yet"', async () => {
  const batch = { id: 'abcdefghijklmnop', label: 'nightly', commit: 'abcdef12', branch: 'main', message: 'm', project: 'p', runs: 3, pending: 0, failed: 0, deleted: 0, versions: [2], last_run_at: '2026-11-02T10:00:00Z' };
  const calls = stub({ 'GET /api/v1/collections/7/batches': url => url.includes('before=ponmlkjihgfedcba') ? { batches: [batch], next: null } : { batches: [], next: 'ponmlkjihgfedcba' } });
  render();
  expect(await screen.findByText(/^None lately from p/)).toBeInTheDocument();
  expect(screen.queryByText(/None yet/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Earlier batches' }));
  expect(await screen.findByRole('link', { name: /^nightly/ })).toBeInTheDocument();
  expect(calls.filter(({ url }) => url.includes('/batches'))).toHaveLength(2);
});

test('inputs can be selected without Edit; Edit stays where it was', async () => {
  stub();
  render();
  fireEvent.click(within(await screen.findByRole('gridcell', { name: '2.png' })).getByRole('checkbox'));
  const bar = await screen.findByRole('region', { name: 'Selection' });
  expect(bar).toHaveTextContent('1 input selected');
  expect(within(bar).getAllByRole('button').map(button => button.textContent)).toEqual(['Clear', 'Select all 3', 'Annotate', 'Copy path', 'Collection', 'Remove…']);
  fireEvent.click(within(bar).getByRole('button', { name: 'Clear' }));
  // a second click on it used to be on the button next to it
  const edit = screen.getByRole('button', { name: 'Edit' });
  fireEvent.click(edit);
  expect(edit).toBeInTheDocument();
  expect(edit).toBeDisabled();
});

describe('its name and description', () => {
  test("Say what it's for: types in the description, not the name", async () => {
    stub();
    render();
    fireEvent.click(await screen.findByRole('button', { name: /Say what it's for/ }));
    expect(within(await screen.findByRole('dialog')).getByLabelText(/Description/)).toHaveFocus();
  });

  test('Enter in a changed name goes to the button, next to what it breaks', async () => {
    const calls = stub();
    render();
    fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename or describe…' }));
    const name = within(await screen.findByRole('dialog')).getByLabelText('Name');
    fireEvent.change(name, { target: { value: 'night/harder' } });
    // not prevented, it would send the form
    expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(false);
    expect(screen.getByRole('button', { name: 'Rename' })).toHaveFocus();
    expect(screen.getByText(/stop finding it/)).toBeInTheDocument();
    expect(calls.some(c => c.method === 'PATCH')).toBe(false);
  });
});

test('What changed: the first ones, and makes the older version the latest again, asking why', async () => {
  const calls = stub({ 'GET /api/v1/collections/7/compare': { from: 1, to: 2, counts: { added: 1201, removed: 0, moved: 0, changed: 0 }, added: [{ input: inputs[2] }], removed: [], changed: [], moved: [] } });
  render();
  fireEvent.click(await screen.findByRole('button', { name: '+1: what @2 changed' }));
  const dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByRole('region', { name: 'Added' })).toHaveTextContent(/and 1,200 more$/);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Make @1 the latest again…' }));
  await waitFor(() => expect(screen.getByLabelText(/Why/)).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Save as @3' }));
  // (the server refuses it when there's a newer one than @2)
  await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toEqual({ restore: 1, base_version: 2 }));
});

test('compared with another version: the older one first', async () => {
  const three = [{ version: 3, size: 3 }, ...versions];
  stub({ 'GET /api/v1/collections/7': { ...collection({ latest_version: 3 }), version: three[1], versions: three } });
  render(<CollectionPage/>, '/p/collections/7?version=2');
  fireEvent.click(await screen.findByRole('button', { name: 'Actions on version 1' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Compare with @2' }));
  expect(await screen.findByRole('dialog', { name: 'What changed from @1 to @2' })).toBeInTheDocument();
});

test('Add to a collection: the arrows choose from the search', async () => {
  stub({ 'GET /api/v1/collections': { can_create: true, collections: [
    collection({ id: 1, name: 'a/old', updated_at: '2026-01-01T00:00:00Z' }), collection({ id: 2, name: 'b/recent' }), collection({ id: 3, name: 'c/chosen', updated_at: '2025-01-01T00:00:00Z' }),
  ] } });
  render(<AddToCollectionDialog project="p" ids={[9]} inputs={[input(9)]} isOpen onClose={() => {}} initial={3}/>, '/p/inputs', 'inputs');
  const names = () => screen.getAllByRole('option').map(option => option.textContent);
  const search = await screen.findByPlaceholderText('Search 3 collections');
  // the one chosen, then the last changed
  await waitFor(() => expect(names().map(name => /[abc]\/\w+?(?=@)/.exec(name)?.[0] ?? name)).toEqual(['c/chosen', 'b/recent', 'a/old']));
  const chosen = () => screen.getAllByRole('option').findIndex(option => option.getAttribute('aria-selected') === 'true');
  expect(chosen()).toBe(0);
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  expect(chosen()).toBe(1);
});

describe('searching collections', () => {
  const found = async (search, archived = []) => {
    stub({ 'GET /api/v1/collections': url => ({ can_create: true, collections: [
      collection({ id: 1, name: 'demo/a', description: `${'Some words before it. '.repeat(12)}Not for the release of May.` }), collection({ id: 2, name: 'release/smoke' }), collection({ id: 3, name: 'release/all' }),
      ...(url.includes('archived=1') ? archived : []),
    ] }) });
    render(<CollectionsPage/>, `/p/collections?q=${search}`, 'collections');
  };
  test('names first, in one list, then what only the description says', async () => {
    await found('release');
      const links = () => screen.getAllByRole('link').map(a => a.getAttribute('href')).filter(href => /collections\/\d+$/.test(href));
    await waitFor(() => expect([...new Set(links())]).toEqual(['/p/collections/3', '/p/collections/2', '/p/collections/1']));
    // no folder's heading between them, and why the last one is there
    expect(screen.queryByRole('heading', { name: 'release' })).toBeNull();
    expect([...document.querySelectorAll('mark')].map(mark => mark.textContent)).toEqual(['release', 'release', 'release']);
  });

  test('an archived one: says so', async () => {
    await found('ancient', [collection({ id: 9, name: 'old/ancient', archived: true })]);
    fireEvent.click(await screen.findByRole('button', { name: 'show it' }));
    await waitFor(() => expect(history.location.search).toContain('archived'));
  });
});

describe('over the inputs: what ran on it, in a few words', () => {
  const line = () => screen.findByRole('button', { name: /· 2 versions$/ });
  const at = new Date(Date.now() - 50 * 60e3).toISOString();
  const batch = { id: 4, label: 'hard', commit: 'abcdef12', branch: 'main', message: 'm', project: 'p', runs: 3, pending: 0, failed: 0, deleted: 0, versions: [2], user_name: null, committer_name: 'alice', last_run_at: at };

  // bug: "Last run", without a date
  test('the last time', async () => {
    stub({ 'GET /api/v1/collections/7/batches': { batches: [batch], next: null } });
    render();
    await waitFor(async () => expect(await line()).toHaveTextContent('Last run 50 minutes ago · 2 versions'));
  });

  test('none', async () => {
    stub();
    render();
    await waitFor(async () => expect(await line()).toHaveTextContent('No batch ran on it · 2 versions'));
  });

  // bug: "No batch ran on it" when the server didn't answer
  test.each([
    ['the server fails', { error: 'boom' }, 400, 'boom'],
    ['it has others to look through', { batches: [], next: 'ponmlkjihgfedcba' }, 200, 'None lately from p'],
  ])('we cannot tell: %s', async (_, answer, status, said) => {
    stub({ 'GET /api/v1/collections/7/batches': answer }, { 'GET /api/v1/collections/7/batches': status });
    render();
    await screen.findByText(new RegExp(said));
    expect(await line()).toHaveTextContent(/^Batches · 2 versions$/);
  });
});

// bug: disabled, without saying why. The server finds the next one, whatever the counts
test('Annotate works when the counts fail', async () => {
  stub({ 'GET /api/v1/collections/7/summary': { error: 'boom' } }, { 'GET /api/v1/collections/7/summary': 400 });
  render();
  await screen.findAllByText(/boom/);
  const annotate = screen.getByRole('button', { name: 'Annotate' });
  expect(annotate).toBeEnabled();
  expect(annotate).toHaveAttribute('title', 'Opens the first input without annotations');
});
