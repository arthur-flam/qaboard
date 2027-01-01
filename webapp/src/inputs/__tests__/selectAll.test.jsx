/**
 * "Select all" asks the server for those that aren't loaded: what it answers is for the filters, and the version, people had then.
 * Run with: cd webapp && npm test -- selectAll
 */
import { act, renderHook, waitFor } from '@testing-library/react';

import { useGallerySelection } from '../annotationsPage/useGallerySelection';
import { useMembersSelection } from '../collections/useMembersSelection';
import { useInputsSelection } from '../inputsPage/useInputsSelection';

const input = id => ({ id, path: `${id}.png` });
const cases = [
  ['on the Inputs page', q => useInputsSelection({ project: 'p', filters: { q }, loaded: [input(1)], count: 3, is_counted: true }), { ids: [1, 2, 3], max: 50000 }],
  ['in a collection', q => useMembersSelection({ project: 'p', id: 7, version: 2, params: { q }, loaded: [input(1)], count: 3 }), { inputs: [1, 2, 3].map(input), total: 3 }],
];

let replies;
beforeEach(() => {
  replies = [];
  vi.stubGlobal('fetch', vi.fn(() => new Promise(resolve => { replies.push(data => resolve(new Response(JSON.stringify(data)))); })));
});
afterEach(() => vi.unstubAllGlobals());

const selected = result => [...result.current.selection.selected.keys()].map(String);

it.each(cases)('%s: all those that match, unless they filter by something else meanwhile', async (_, useSelection, all) => {
  const { result, rerender } = renderHook(({ q }) => useSelection(q), { initialProps: { q: 'night' } });
  const select_all = async meanwhile => {
    act(() => { result.current.selectAll(); });
    expect(result.current.selecting).toBe(true);
    meanwhile?.();
    await act(async () => replies.pop()(all));
    await waitFor(() => expect(result.current.selecting).toBe(false));
  };
  await select_all(() => rerender({ q: 'day' }));
  expect(selected(result)).toEqual([]);
  await select_all();
  expect(selected(result)).toEqual(['1', '2', '3']);
});

it('of annotations, once the pages people scrolled over are loaded too', () => {
  const loadMore = vi.fn();
  const paged = { count: 3, loadMore, hasNextPage: false, isFetching: true };
  const { result, rerender } = renderHook(({ items }) => useGallerySelection({ list_key: 'all', paged, items, is_deleted: a => a.id === 2 }), {
    initialProps: { items: [undefined, { id: 2 }, { id: 3 }] },
  });
  act(() => { result.current.selectAll(); });
  expect([result.current.selecting, selected(result), loadMore.mock.calls]).toEqual([true, [], [[2]]]);
  rerender({ items: [{ id: 1 }, { id: 2 }, { id: 3 }] });
  expect([result.current.selecting, selected(result), result.current.is_all]).toEqual([false, ['1', '3'], true]);
});

it('nothing is selected in another version of a collection', () => {
  const { result, rerender } = renderHook(({ version }) => useMembersSelection({ project: 'p', id: 7, version, params: {}, loaded: [input(1)], count: 1 }), { initialProps: { version: 2 } });
  act(() => { result.current.selectAll(); });
  expect(selected(result)).toEqual(['1']);
  rerender({ version: 1 });
  expect(selected(result)).toEqual([]);
});
