/**
 * A collection's page, the Collections page, and the panel that lists them.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/collectionPages
 */
import { screen, fireEvent, waitFor, within, act, renderHook } from '@testing-library/react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';

import { code, makeQueryClient } from '../../test-utils';
import { toaster } from '../../toaster';
import { collectionQuery } from '../api';
import { useCollectionActions } from '../hooks';
import CollectionPage from '../CollectionPage';
import CollectionsPage from '../CollectionsPage';
import { CollectionsPanel } from '../CollectionsPanel';
import { copyWithToast } from '../../utils/clipboard';
import { usePrefsStore } from '../../stores/prefs';
import { summary } from '../collections/__tests__/answers';
import { input, inputs, collection, stubApi, renderAt, query_of, tick } from './server';
import './viewerCode';

vi.mock('../../utils/clipboard', async original => ({ ...await original(), copyWithToast: vi.fn() }));

const versions = [
  { version: 2, created_by: { user_name: 'bob', full_name: 'Bob B' }, created_at: '2026-11-02T10:00:00Z', notes: 'Removed blurry ones', size: 3 },
  { version: 1, created_by: { user_name: 'alice', full_name: 'Alice A' }, created_at: '2026-11-01T10:00:00Z', notes: '', size: 4 },
];

const collection_answer = (fields = {}) => ({ ...collection(), version: versions[0], versions, ...fields });

describe('a collection', () => {
  test('says how many of its inputs have a missing file', async () => {
    stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: [inputs[0], input(2, { file_missing_since: '2026-11-30T10:00:00Z' })], total: 2, missing: 1 },
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    expect(await screen.findByText('1 input of this version has a missing file')).toBeInTheDocument();
    const tile = await screen.findByRole('gridcell', { name: 'IMG_0002.raw' });
    expect(within(tile).getByText('file missing')).toBeInTheDocument();
    expect(within(screen.getByRole('gridcell', { name: 'IMG_0001.raw' })).queryByText('file missing')).toBeNull();
  });

  test('its header, versions, inputs, and how to use it', async () => {
    stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: inputs.slice(0, 3), total: 3 },
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    expect(await screen.findByRole('heading', { name: /^night ?\/ ?hard-cases$/ })).toBeInTheDocument();
    // back to the Collections, not the Inputs: they're two pages
    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(breadcrumb).getByRole('link', { name: /Collections/ })).toHaveAttribute('href', '/p/collections');
    expect(within(breadcrumb).queryByRole('link', { name: /Inputs/ })).toBeNull();
    expect(screen.getByRole('button', { name: '@2 · latest: pick another version' })).toBeInTheDocument();
    expect(screen.getByText('Hard night scenes')).toBeInTheDocument();
    const tile = await screen.findByRole('gridcell', { name: 'IMG_0003.raw' });
    expect(tile.querySelector('img')).toHaveAttribute('src', '/api/v1/inputs/3/thumbnail?project=p');
    expect(screen.getByText('Removed blurry ones')).toBeInTheDocument();

    const how = () => screen.getAllByRole('button', { name: 'How to run on it' })[0];
    how().focus();
    fireEvent.click(how());
    expect(await screen.findByLabelText('qa/batches.yaml')).toHaveTextContent('collections: - night/hard-cases@2');
    fireEvent.click(screen.getByRole('button', { name: 'Copy the YAML' }));
    expect(copyWithToast).toHaveBeenCalledWith(expect.stringContaining('  collections:\n    - night/hard-cases@2'), { what: 'the YAML' });
    fireEvent.click(screen.getByRole('tab', { name: 'In Python' }));
    await waitFor(() => expect(query_of().tab).toBe('python'));
    expect(screen.getByLabelText('Python', { selector: 'pre' })).toHaveTextContent('collections.get("night/hard-cases@2", project=project)');
    expect(screen.getByLabelText('Python', { selector: 'pre' })).toHaveTextContent('for item in collection:');
    expect(screen.getByLabelText('Python', { selector: 'pre' })).toHaveTextContent('item.absolute_path');
    fireEvent.click(screen.getByRole('radio', { name: /The latest/ }));
    expect(screen.getByLabelText('Python', { selector: 'pre' })).toHaveTextContent('collections.get("night/hard-cases", project=project)');

    // closed: the focus is back where it was
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(how()).toHaveFocus());
  });

  test('favorite', async () => {
    let favorite = false;
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: [], total: 0 },
      'GET /api/v1/collections/7': () => [200, collection_answer({ favorite })],
      'GET /api/v1/collections': () => [200, { collections: [collection({ favorite })] }],
      'PUT /api/v1/collections/7/favorite': () => { favorite = true; return [200, { id: 7, favorite }]; },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Add to favorites' }));
    expect(await screen.findByRole('button', { name: 'Favorite' })).toHaveAttribute('aria-pressed', 'true');
    expect(calls.find(c => c.method === 'PUT').url).toBe('/api/v1/collections/7/favorite?project=p');
    expect(screen.getByText('This version has no inputs')).toBeInTheDocument();
  });

  test('archiving shows at once, with an Undo; it goes back if the server refuses', async () => {
    let archived = false;
    let refuses = false;
    let answer;
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: [], total: 0 },
      'GET /api/v1/collections/7': () => [200, collection_answer({ archived })],
      'GET /api/v1/collections': () => [200, { collections: [collection({ archived })] }],
      'PATCH /api/v1/collections/7': (url, init) => {
        if (refuses) return [403, { error: 'Developers only' }];
        archived = JSON.parse(init.body).archived;
        return [200, collection_answer({ archived })];
      },
    });
    const send = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => {
      if (init?.method === 'PATCH') await new Promise(resolve => { answer = resolve; });
      return send(url, init);
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    const archive = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'More actions' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
      expect(await screen.findByText(/Archived: it's hidden from lists/)).toBeInTheDocument();
    };
    await archive();
    expect(toaster.show).not.toHaveBeenCalled();
    await act(async () => answer());
    await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Archived night / hard-cases') })));
    const { action } = vi.mocked(toaster.show).mock.lastCall[0];
    expect(action.text).toBe('Undo');
    await act(async () => { action.onClick(); });
    await waitFor(() => expect(screen.queryByText(/Archived: it's hidden from lists/)).toBeNull());
    await act(async () => answer());
    expect(calls.filter(c => c.method === 'PATCH').map(c => c.body)).toEqual([{ archived: true }, { archived: false }]);
    await waitFor(() => expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Unarchived night / hard-cases', action: undefined })));

    refuses = true;
    await archive();
    await act(async () => answer());
    await waitFor(() => expect(screen.queryByText(/Archived: it's hidden from lists/)).toBeNull());
    expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Could not archive the collection: Developers only' }));
  });

  // (without the page: what it shows is the cache's)
  test('pins show at once: two quick ones, the first refused', async () => {
    const [optics, isp] = [{ id: 11, name: 'optics' }, { id: 12, name: 'isp' }];
    let pinned_for = [];
    const answers = {};
    stubApi({
      'GET /api/v1/collections/7': () => [200, collection_answer({ pinned_for })],
      'PUT /api/v1/collections/7/pin': (_, init) => new Promise(resolve => { answers[JSON.parse(init.body).group] = (...answer) => resolve(answer); }),
    });
    const client = makeQueryClient();
    const { result } = renderHook(() => ({ shown: useQuery(collectionQuery(7, undefined, 'p')).data, actions: useCollectionActions('p') }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
    const pins = () => result.current.shown?.pinned_for.map(group => group.name);
    await waitFor(() => expect(pins()).toEqual([]));
    const pin = group => { result.current.actions.togglePin(result.current.shown, group).catch(() => {}); };
    act(() => pin(optics));
    await waitFor(() => expect(pins()).toEqual(['optics']));
    act(() => pin(isp));
    await waitFor(() => expect(pins()).toEqual(['optics', 'isp']));
    await waitFor(() => expect(Object.keys(answers)).toEqual(['11', '12']));
    await act(async () => answers[11](403, { error: 'Not in this group' }));
    await waitFor(() => expect(pins()).toEqual(['isp']));
    pinned_for = [isp];
    await act(async () => answers[12](200, collection_answer({ pinned_for })));
    await waitFor(() => expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Pinned night / hard-cases for isp' })));
    expect(pins()).toEqual(['isp']);
  });

  test('a personal collection: no pins, its creator shares it', async () => {
    let shared = false;
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: [], total: 0 },
      'GET /api/v1/collections/7': () => [200, collection_answer({ shared, mine: true })],
      'GET /api/v1/collections': () => [200, { collections: [collection({ shared, mine: true })] }],
      'PATCH /api/v1/collections/7': () => { shared = true; return [200, collection_answer({ shared, mine: true })]; },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    expect(await screen.findByText('personal')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Share with the project' }));
    await waitFor(() => expect(calls.find(c => c.method === 'PATCH')?.body).toEqual({ shared: true }));
    await waitFor(() => expect(screen.queryByText('personal')).not.toBeInTheDocument());
  });

  test("pinning for everyone follows the collection's project, not the viewed one", async () => {
    // an ancestor's collection seen from p, whose owners can pin for everyone in p but not in the ancestor
    stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: [], total: 0 },
      'GET /api/v1/collections/7': collection_answer({ project: 'group', inherited: true, can_pin_everyone: false }),
      'GET /api/v1/collections': { collections: [collection()], can_pin_everyone: true, my_groups: [] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Pin' }));
    const everyone_item = await screen.findByRole('menuitem', { name: /Everyone on the project/ });
    expect(everyone_item).toHaveAttribute('aria-disabled', 'true');
  });

  test('edit: remove inputs, save the next version; someone saved meanwhile: save anyway', async () => {
    let attempts = 0;
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: inputs.slice(0, 3), total: 3 },
      'POST /api/v1/collections/7/versions': () => ++attempts === 1
        ? [409, { error: 'stale_version', base_version: 2, latest_version: 3 }]
        : [201, collection_answer({ latest_version: 4 })],
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    await tick('IMG_0002.raw');
    const bar = screen.getByRole('region', { name: 'Editing' });
    fireEvent.click(within(bar).getByRole('button', { name: 'Remove 1' }));
    expect(screen.getByRole('gridcell', { name: 'IMG_0002.raw, removed' })).toBeInTheDocument();
    fireEvent.change(within(bar).getByLabelText('Notes for the new version'), { target: { value: 'Too dark' } });
    fireEvent.click(within(bar).getByRole('button', { name: 'Save version 3' }));

    expect(await screen.findByText(/Someone saved @3/)).toBeInTheDocument();
    expect(calls.find(c => c.method === 'POST').body).toEqual({ inputs: [1, 3], base_version: 2, notes: 'Too dark' });
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway, as @4' }));
    await waitFor(() => expect(attempts).toBe(2));
    expect(calls.filter(c => c.method === 'POST')[1].body).toEqual({ inputs: [1, 3], base_version: 3, notes: 'Too dark' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Editing' })).not.toBeInTheDocument());
  });

  test("what's in it: a value filters the inputs, and the numbers", async () => {
    const metadata = [{ key: 'scene', type: 'text', count: 3, distinct: 2, values: [{ value: 'night', count: 2 }, { value: 'indoor', count: 1 }] }];
    const calls = stubApi({
      'GET /api/v1/collections/7/summary': summary({ metadata, annotations: { annotated: 1, of: 3, labels: [{ label: 'car', count: 1 }] }, never_run: 2 }),
      'GET /api/v1/collections/7/inputs': url => [200, { inputs: inputs.slice(0, url.includes('scene') ? 2 : 3), total: url.includes('scene') ? 2 : 3 }],
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(within(await screen.findByRole('region', { name: 'scene' })).getByRole('button', { name: /night/ }));
    expect(await screen.findByText('2 of 3')).toBeInTheDocument();
    expect(calls.some(c => c.url.includes('/summary?') && c.url.includes('scene'))).toBe(true);
    expect(within(screen.getByRole('region', { name: 'scene' })).getByRole('button', { name: /night/ })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '2 never run' }));
    await waitFor(() => expect(calls.some(c => c.url.includes('/inputs?') && c.url.includes('scene') && c.url.includes('never_run=1'))).toBe(true));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(query_of().meta).toBe(undefined));
    expect(query_of().never_run).toBe(undefined);
  });

  test('annotate: opens the first input without annotations', async () => {
    const calls = stubApi({
      'GET /api/v1/collections/7/inputs': url => [200, url.includes('without_annotations=1') ? { inputs: [inputs[1]], total: 1 } : { inputs: inputs.slice(0, 3), total: 3 }],
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Annotate' }));
    await waitFor(() => expect(query_of()).toMatchObject({ without_annotations: '1', input: inputs[1].path }));
    expect(calls.some(c => c.url.includes('limit=1&') || c.url.endsWith('limit=1'))).toBe(true);
  });

  test('batches that ran on it, latest first, each to its results', async () => {
    const batch = { id: 1, label: 'release', project: 'p', commit: 'abcdef', branch: 'main', message: 'Sharper', user_name: 'bob', committer_name: 'Bob B', last_run_at: '2026-11-03T10:00:00Z', runs: 3, pending: 0, failed: 1, deleted: 0, versions: [1] };
    stubApi({
      'GET /api/v1/collections/7/batches': { batches: [batch], next: null },
      'GET /api/v1/collections/7/inputs': { inputs: inputs.slice(0, 3), total: 3 },
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    const link = await screen.findByRole('link', { name: /release/ });
    expect(link).toHaveAttribute('href', '/p/commit/abcdef?batch=release');
    expect(link).toHaveTextContent('release@11 failedSharper3 runs');
    // on an older version than the latest
    expect(within(link).getByText('@1')).toHaveAttribute('title', expect.stringContaining('The latest version is @2'));
  });

  test('makes an old version the latest again', async () => {
    const calls = stubApi({
      'POST /api/v1/collections/7/versions': () => [201, collection_answer({ latest_version: 3 })],
      'GET /api/v1/collections/7/inputs': { inputs: inputs.slice(0, 3), total: 3 },
      'GET /api/v1/collections/7': collection_answer(),
      'GET /api/v1/collections': { collections: [collection()] },
    });
    renderAt('collection', '/p/collections/7', <CollectionPage/>);
    fireEvent.click(await screen.findByRole('button', { name: 'Actions on version 1' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Make @1 the latest again/ }));
    fireEvent.change(await screen.findByLabelText('Why'), { target: { value: 'too strict' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as @3' }));
    await waitFor(() => expect(calls.find(c => c.method === 'POST')?.body).toEqual({ restore: 1, base_version: 2, notes: 'Back to @1: too strict' }));
  });

  test("an older version, and collections that don't exist", async () => {
    stubApi({
      'GET /api/v1/collections/7/inputs': { inputs: inputs.slice(0, 4), total: 4 },
      'GET /api/v1/collections/7': collection_answer({ version: versions[1] }),
      'GET /api/v1/collections/8': () => [404, { error: 'not found' }],
      'GET /api/v1/collections': { collections: [] },
    });
    const { unmount } = renderAt('collection', '/p/collections/7?version=1', <CollectionPage/>);
    expect(await screen.findByText(/You're looking at/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '@1: pick another version' })).toBeInTheDocument();
    unmount();
    renderAt('collection', '/p/collections/8', <CollectionPage/>);
    expect(await screen.findByText('Could not find the collection')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'All collections' })).toHaveAttribute('href', '/p/collections');
  });
});

describe('the Collections page', () => {
  const list = [
    collection({ id: 1, name: 'night/b', description: 'Blurry nights', size: 1, updated_by: { id: 2, user_name: 'bob', full_name: 'Bob B' } }),
    collection({ id: 2, name: 'night/a', favorite: true }),
    collection({ id: 3, name: 'ci/regression', pinned_for: [{ id: 5, name: 'af-team' }], pinned: true }),
    collection({ id: 4, name: 'calib', project: 'parent', inherited: true, ref: 'parent:calib' }),
  ];

  test('regions of inputs are not called inputs', async () => {
    stubApi({ 'GET /api/v1/collections': { collections: [collection({ size: 2, regions: 2, region_inputs: 1 })] } });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    expect(await screen.findByText(/2 regions of 1 input/)).toBeInTheDocument();
  });

  test("pinned and favorites first, then by folder, and the parent projects' marked", async () => {
    const more = ['night/b', 'night/c', 'night/d'].map((name, i) => collection({ id: 11 + i, name, ref: name, description: '' }));
    const named = [...list.slice(1), { ...list[0], ref: 'night/b' }, ...more.slice(1), collection({ id: 20, name: 'solo/one', ref: 'solo/one' })];
    const calls = stubApi({ 'GET /api/v1/collections': { collections: named }, 'PUT /api/v1/collections/1/favorite': { id: 1, favorite: true } });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    // the loading skeleton has the same heading: wait for the list
    const pinned = await screen.findByRole('region', { name: 'Pinned' });
    expect(screen.getByRole('heading', { name: 'Collections' })).toBeInTheDocument();
    expect(within(pinned).getByRole('link', { name: 'ci / regression' })).toHaveAttribute('href', '/p/collections/3');
    expect(within(screen.getByRole('region', { name: 'Favorites' })).getByRole('link', { name: 'night / a' })).toBeInTheDocument();
    // "night" holds b, c and d, and says that a is above. A folder of one doesn't take a row
    const night = screen.getByRole('region', { name: 'night' });
    const fold = within(night).getByRole('button', { name: /^night/ });
    expect(fold).toHaveTextContent('night3, and 1 above');
    expect(within(screen.getByRole('region', { name: 'Others' })).getByRole('link', { name: 'solo / one' })).toBeInTheDocument();
    const b = within(night).getByRole('link', { name: 'b' });
    expect(b).toHaveAttribute('href', '/p/collections/1');
    const card = b.closest('li');
    expect(card).toHaveTextContent('Blurry nights');
    expect(card).toHaveTextContent('1 input · @2');
    expect(card).toHaveTextContent('by Bob B');
    fireEvent.click(fold);
    expect(within(night).queryByRole('link', { name: 'b' })).toBeNull();
    fireEvent.click(fold);
    // the parent's: listed apart
    expect(within(screen.getByRole('region', { name: 'From parent' })).getByRole('link', { name: 'calib' })).toBeInTheDocument();
    fireEvent.click(within(night).getByRole('button', { name: 'Add night / b to favorites' }));
    await waitFor(() => expect(calls.some(c => c.method === 'PUT' && c.url.includes('/collections/1/favorite'))).toBe(true));
  });

  test('covers are asked with the list, not one by one', async () => {
    const calls = stubApi({ 'GET /api/v1/collections': { collections: [{ ...list[0], covers: [{ input: input(1), region: null }, { input: input(2), region: null }] }] } });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    await waitFor(() => expect(document.querySelectorAll('img[src*="/inputs/"]')).toHaveLength(2));
    expect(calls.filter(c => c.url.includes('/collections')).every(c => /\/api\/v1\/collections\?/.test(c.url))).toBe(true);
    expect(calls.some(c => c.url.includes('covers=4'))).toBe(true);
  });

  test('a list to sort, and to archive several at once', async () => {
    usePrefsStore.setState({ collectionsView: 'list' });
    const named = [collection({ id: 1, name: 'a', size: 2 }), collection({ id: 2, name: 'b', size: 9 }), collection({ id: 3, name: 'c', size: 5, can_edit: false })];
    const calls = stubApi({ 'GET /api/v1/collections': { collections: named }, 'PATCH /api/v1/collections/': {} });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    const table = await screen.findByRole('table', { name: 'Collections' });
    fireEvent.click(within(table).getByRole('button', { name: "What's in it" }));
    await waitFor(() => expect(within(table).getAllByRole('link').map(link => link.textContent)).toEqual(['b', 'c', 'a']));
    expect(query_of().sort).toBe('size');
    // not those that they can't change
    fireEvent.click(within(table).getByRole('checkbox', { name: 'Select them all' }));
    expect(within(table).queryByRole('checkbox', { name: 'Select c' })).toBeNull();
    const bar = screen.getByRole('region', { name: 'Selected collections' });
    expect(bar).toHaveTextContent('2 selected');
    fireEvent.click(within(bar).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(calls.filter(c => c.method === 'PATCH').map(c => [c.url.split('?')[0], c.body])).toEqual([['/api/v1/collections/2', { archived: true }], ['/api/v1/collections/1', { archived: true }]]));
  });

  test('search, archived, and how to make a new one', async () => {
    const calls = stubApi({
      'GET /api/v1/collections': url => [200, { collections: url.includes('archived=1') ? [...list, collection({ id: 9, name: 'old', archived: true })] : list }],
    });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    const search = await screen.findByRole('searchbox', { name: 'Search collections' });
    fireEvent.change(search, { target: { value: 'blurry' } });
    expect(screen.getByRole('link', { name: 'night / b' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'calib' })).toBeNull();
    fireEvent.change(search, { target: { value: 'nothing like it' } });
    expect(screen.getByText('No collection matches')).toBeInTheDocument();
    fireEvent.change(search, { target: { value: '' } });

    expect(screen.queryByRole('link', { name: 'old' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Show archived' }));
    expect(await screen.findByRole('link', { name: 'old' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'old' }).closest('li')).toHaveTextContent('archived');
    expect(calls.some(c => c.url.includes('archived=1'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'New collection' }));
    const help = screen.getByRole('region', { name: 'New collection' });
    expect(help).toHaveTextContent('select inputs, then Collection, Save as collection…');
    expect(within(help).getByRole('link', { name: /Select inputs/ })).toHaveAttribute('href', '/p/inputs');
  });

  test('none yet: what they are for, and the parent projects\' they can use', async () => {
    stubApi({ 'GET /api/v1/collections': { collections: [list[3]] } });
    renderAt('collections', '/p/collections', <CollectionsPage/>);
    expect(await screen.findByRole('heading', { name: 'No collections in p yet' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Select inputs' })).toHaveAttribute('href', '/p/inputs');
    expect(screen.getByRole('link', { name: 'parent:calib' })).toHaveAttribute('href', '/p/collections/4');
    // the batch file's syntax
    expect(screen.getByText(code(/collections:\s+- night\/hard-cases@1/))).toBeInTheDocument();
  });
});

describe('the collections panel', () => {
  test('pinned, favorites, then by group; favorites toggle', async () => {
    const list = [
      collection({ id: 1, name: 'night/b' }),
      collection({ id: 2, name: 'night/a', favorite: true }),
      collection({ id: 3, name: 'ci/regression', pinned_for: [{ id: 5, name: 'af-team' }], pinned: true }),
      collection({ id: 4, name: 'calib', project: 'parent', inherited: true, ref: 'parent:calib' }),
    ];
    const calls = stubApi({ 'GET /api/v1/collections': { collections: list }, 'DELETE /api/v1/collections/2/favorite': { id: 2, favorite: false } });
    renderAt('inputs', '/p/inputs', <CollectionsPanel project="p"/>);
    const panel = await screen.findByRole('menu', { name: 'Collections' });
    expect(await within(panel).findByText('Pinned')).toBeInTheDocument();
    expect(within(panel).getByText('ci / regression')).toBeInTheDocument();
    expect(within(panel).getByText('Favorites')).toBeInTheDocument();
    expect(within(panel).getByText('From parent')).toBeInTheDocument();
    expect(within(panel).getByText('night')).toBeInTheDocument();
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Remove night / a from favorites' })[0]);
    await waitFor(() => expect(calls.some(c => c.method === 'DELETE')).toBe(true));
  });

  test('none yet: what they are, nothing about archived ones or other pages', async () => {
    stubApi({ 'GET /api/v1/collections': { collections: [], archived_count: 0 } });
    renderAt('inputs', '/p/inputs', <CollectionsPanel project="p" on_inputs_page/>);
    expect(await screen.findByText(/No collections yet/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText(/archived/)).not.toBeInTheDocument();
    expect(screen.queryByText('Browse the inputs')).not.toBeInTheDocument();
    expect(screen.queryByText('All the collections')).not.toBeInTheDocument();
  });

  test('only archived ones: where they are', async () => {
    stubApi({ 'GET /api/v1/collections': { collections: [], archived_count: 2 } });
    renderAt('inputs', '/p/inputs', <CollectionsPanel project="p"/>);
    expect(await screen.findByText(/2 archived, on the Collections page/)).toBeInTheDocument();
    expect(screen.getByText('All the collections')).toBeInTheDocument();
    expect(screen.getByText('Browse the inputs')).toBeInTheDocument();
  });
});
