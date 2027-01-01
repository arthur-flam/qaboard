/**
 * What's selected on the three pages with a grid (useGridSelection.js): Inputs, a collection, Annotations. With their own queries, on a server with long lists:
 * only the start and the place people scrolled to are loaded.
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/gridSelection
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';

import { makeQueryClient } from '../../test-utils';
import { toaster } from '../../toaster';
import { annotationsQuery, filters_from_query, view_from_query } from '../annotationsPage/browse';
import { useGallerySelection } from '../annotationsPage/useGallerySelection';
import { useLatest } from '../annotationsPage/useLatest';
import { collectionInputsQuery, filters_key, inputs_filters_from_query, inputsQuery } from '../api';
import { useInputsSelection } from '../inputsPage/useInputsSelection';
import { empty_selection, pick_in_selection } from '../gridSelection';
import { useGridSelection } from '../useGridSelection';
import { usePaged, usePagedInputs } from '../usePaged';

const useCollection = ({ where, q }) => {
  const paged = usePagedInputs({ ...collectionInputsQuery(where, null, { q, project: 'p' }), placeholderData: previous => previous });
  const picked = useGridSelection({ of: where, list_key: JSON.stringify([where, q]), paged, noun: 'input' });
  return { paged, picked: { ...picked, count: picked.selection.selected.size } };
};
// As each page calls it: `where` is the project or the collection, `q` what's searched
const pages = {
  Inputs: ({ where, q }) => {
    const filters = inputs_filters_from_query({ q });
    const paged = usePagedInputs(inputsQuery(where, filters));
    return { paged, picked: useInputsSelection({ project: where, filters, paged, is_counted: !paged.isPending && !paged.isPlaceholderData }), key: filters_key(filters) };
  },
  'a collection': useCollection,
  Annotations: ({ where, q }) => {
    const query = annotationsQuery(where, filters_from_query({ q }), view_from_query({}));
    const paged = usePaged(query, { rows: 'annotations' });
    const { items, latest, is_deleted } = useLatest(where, paged.items, paged.dataUpdatedAt);
    const picked = useGallerySelection({ list_key: JSON.stringify(query.queryKey), paged, items, latest, is_deleted });
    return { paged, picked: { ...picked, count: picked.selected.length } };
  },
};

// `size`: how many there are. `hold(url)`: a promise to wait for before the answer. `added`: how many were added before all the others since the list was loaded
const serve = server => vi.stubGlobal('fetch', vi.fn(async url => {
  const params = new URL(url, 'http://x').searchParams;
  await server.hold?.(params, url);
  if (server.failing) return new Response(JSON.stringify({ error: 'boom' }), { status: 400 });
  // like the server, which has a limit for each
  if (Number(params.get('limit')) > (url.includes('/annotations') ? 200 : 1000)) return new Response(JSON.stringify({ error: 'limit is too high' }), { status: 400 });
  const total = params.get('q') ? 5 : server.size, added = server.added ?? 0;
  const row = index => ({ id: index < added ? 90000 + index : index - added + 1, path: `${index}.png`, name: `${index}.png`, database: '/data', version: 1, set_id: 1, labels: [], region: { type: 'point', x: 1, y: 1 }, input_id: 7 });
  const from = Number(params.get('offset') ?? 0);
  const rows = Array.from({ length: Math.max(0, Math.min(Number(params.get('limit') ?? total), total - from)) }, (_, i) => row(from + i));
  const answer = params.get('fields') === 'id' ? { ids: rows.map(({ id }) => id) }
    : url.includes('/annotations') ? { annotations: rows.map(({ path, name, database, ...a }) => ({ ...a, input: { id: 7, path, name, database } })), sets: [], total: params.get('total') === '0' ? null : total }
    : { inputs: rows, total };
  return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
}));

const open = async (page, server) => {
  serve(server);
  const client = makeQueryClient();
  const view = renderHook(pages[page], { initialProps: { where: '1' }, wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  const now = () => view.result.current;
  await waitFor(() => expect(now().paged.isPending).toBe(false));
  return {
    now,
    go: where => view.rerender({ where: '1', ...where }),
    // people drag the scrollbar there
    scroll: async index => {
      act(() => now().paged.loadMore(index + 5, index));
      await waitFor(() => expect(now().paged.items[index]).toBeTruthy());
    },
    tick: index => act(() => now().picked.grid.onSelectionChange(pick_in_selection(now().picked.selection, index, now().paged.item_at))),
    range: index => act(() => { now().picked.grid.onSelectRange(now().picked.selection.anchor, index); }),
    all: () => act(() => { now().picked.grid.onSelectAll(); }),
  };
};
const gate = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release: () => act(async () => release()) };
};

afterEach(() => { vi.unstubAllGlobals(); vi.mocked(toaster.show).mockClear(); });

describe.each(Object.keys(pages))('%s', page => {
  // bug: "107 annotations selected" for a range of 1,397: those that weren't loaded were left out
  test('a range over some that are not loaded: they are asked for, and it is said meanwhile', async () => {
    const server = { size: 2000 };
    const { now, scroll, tick, range } = await open(page, server);
    tick(1);
    await scroll(900);
    expect(now().paged.items[500]).toBeUndefined();
    const { promise, release } = gate();
    server.hold = () => promise;
    range(900);
    expect(now().picked.count).toBe(1);
    expect(now().picked.more_words).toBe(', selecting 900…');
    await release();
    await waitFor(() => expect(now().picked.count).toBe(900));
    expect(now().picked.more_words).toBe('');
    const ids = [...now().picked.selection.selected.values()].map(({ id }) => id);
    expect([Math.min(...ids), Math.max(...ids)]).toEqual([2, 901]);
    // the next one starts from the same
    expect(now().picked.selection.anchor).toBe(1);
  });

  test.each([3, 30])('...from its first to its last, also when %i others were added before them', async added => {
    const server = { size: 2000 };
    const { now, scroll, tick, range } = await open(page, server);
    tick(1);
    await scroll(900);
    server.added = added;
    range(900);
    await waitFor(() => expect(now().picked.count).toBe(900));
    const ids = [...now().picked.selection.selected.values()].map(({ id }) => id);
    expect([Math.min(...ids), Math.max(...ids)]).toEqual([2, 901]);
  });

  test('...that cannot be had: nothing more is selected, and it says why', async () => {
    const server = { size: 2000 };
    const { now, scroll, tick, range } = await open(page, server);
    tick(1);
    await scroll(900);
    server.failing = true;
    range(900);
    await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'Could not select them: boom' })));
    expect(now().picked.count).toBe(1);
    expect(now().picked.more_words).toBe('');
  });

  // bug: an input of street/parking was "1 to remove" from sound/wind
  test('another project or collection: nothing is selected, nor will be what was asked for the other', async () => {
    const server = { size: 2000 };
    const { now, scroll, tick, range, go } = await open(page, server);
    tick(1);
    await scroll(900);
    const { promise, release } = gate();
    server.hold = params => Number(params.get('offset')) < 900 && Number(params.get('limit')) > 100 ? promise : null;
    range(900);
    go({ where: '2' });
    expect(now().picked.count).toBe(0);
    await release();
    await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
    expect(now().picked.count).toBe(0);
  });

  test('all, and they filter by something else before the answer: nothing is selected', async () => {
    const server = { size: 2000 };
    const { now, go, all } = await open(page, server);
    const { promise, release } = gate();
    server.hold = params => params.get('q') ? null : promise;
    all();
    expect(now().picked.selecting).toBe(page === 'Annotations' ? 1000 : 2000);
    go({ q: 'coffee' });
    expect(now().picked.selecting).toBe(0);
    await release();
    await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
    expect(now().picked.count).toBe(0);
  });

  test.each([
    ['Clear', picked => picked.clear()], ['Escape', picked => picked.grid.onSelectionChange(empty_selection)],
  ])('all, and %s before the answer: nothing is selected', async (_, clear) => {
    const server = { size: 2000 };
    const { now, all } = await open(page, server);
    const { promise, release } = gate();
    server.hold = () => promise;
    all();
    act(() => clear(now().picked));
    await release();
    expect([now().picked.count, now().picked.selecting]).toEqual([0, 0]);
  });

  // bug: "24 inputs selected" when the search found one
  test('all, while the list of the other filters still shows: not those', async () => {
    const server = { size: 30 };
    const { now, go, all } = await open(page, server);
    const { promise, release } = gate();
    server.hold = params => params.get('q') ? promise : null;
    go({ q: 'coffee' });
    expect(now().paged.isPlaceholderData).toBe(true);
    all();
    expect(now().picked.count).toBe(0);
    await release();
    await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
    all();
    await waitFor(() => expect(now().picked.count).toBe(5));
  });

  test('a range does not start in the list of the other filters', async () => {
    const { now, go, tick } = await open(page, { size: 30 });
    tick(20);
    go({ q: 'coffee' });
    expect(now().picked.selection.anchor).toBeNull();
  });
});

test('Annotations: at most 1,000 at once, said', async () => {
  const { now, scroll, tick, range, all } = await open('Annotations', { size: 2000 });
  tick(1);
  await scroll(1500);
  range(1500);
  expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'These are 1,500 annotations: at most 1,000 can be selected at once.' }));
  expect(now().picked.count).toBe(1);
  // with those selected before
  range(900);
  await waitFor(() => expect(now().picked.count).toBe(900));
  tick(1500);
  range(1600);
  await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'At most 1,000 annotations can be selected at once.' })));
  expect(now().picked.count).toBe(901);
  all();
  await waitFor(() => expect(now().picked.count).toBe(1000));
  expect(now().picked.is_all).toBe(true);
});

test('Inputs: those selected with other filters stay', async () => {
  const { now, go, tick, range } = await open('Inputs', { size: 30 });
  tick(20);
  go({ q: 'coffee' });
  await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
  expect(now().picked.ids).toEqual([21]);
  // and all those that match now
  tick(0);
  range(4);
  expect([now().picked.count, now().picked.is_all, now().picked.selection.matching]).toEqual([6, false, undefined]);
});

test('Inputs: all those that match are not all those of other filters', async () => {
  const { now, go, all } = await open('Inputs', { size: 30 });
  go({ q: 'coffee' });
  await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
  all();
  expect([now().picked.count, now().picked.is_all]).toEqual([5, true]);
  go({ q: 'tea' });
  await waitFor(() => expect(now().paged.isPlaceholderData).toBe(false));
  expect([now().picked.count, now().picked.is_all]).toEqual([5, false]);
});
