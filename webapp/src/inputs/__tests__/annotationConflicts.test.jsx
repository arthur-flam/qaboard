/**
 * What can go wrong between what people do and what the server says: answers that cross, get lost, conflicts with others, someone else who signs
 * in. A case each, with the fewest steps. At random: annotationsModel.test.jsx. The store alone: pendingAnnotations.test.js.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { annotationGroupsQuery, inputAnnotationsKey, OWN_GROUP } from '../annotations';
import { useInputAnnotations } from '../useAnnotations';
import { RegionLabel } from '../RegionLabel';
import { try_now, useUnsavedStore } from '../keepTrying';
import { toaster } from '../../toaster';
import { logged_out_user, setUser, userQuery } from '../../api/queries';

const person = (user_id, name) => ({ ...logged_out_user, is_logged: true, user_id, user_name: name, full_name: name });
const alice = person(1, 'Alice'), bob = person(2, 'Bob');
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const size = { w: 20, h: 20, image_width: 100, image_height: 100 };
const on_server = (id, fields) => ({
  id, set_id: 2, input_id: 5, region: { type: 'bbox', x: id, y: 0, ...size }, labels: [], description: '', version: 1, can_edit: true, created_by: { id: 1 }, ...fields,
});
const box = { group: 2, x: 9, y: 0, ...size, labels: [] };

// `requests`: those that change something, answered when a test says. `list`, `sets`: what the server has, for who asks.
let requests, client, session, list, sets;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  [requests, session, list, sets] = [[], alice, [on_server(1)], []];
  vi.spyOn(toaster, 'show').mockImplementation(() => 't');
  vi.stubGlobal('fetch', vi.fn((url, { method = 'GET', body } = {}) => {
    if (url.includes('/user/me')) return Promise.resolve(json(session ? { ...session, is_authenticated: true } : { is_authenticated: false }));
    if (method === 'GET') return Promise.resolve(json(url.includes('/inputs/') ? { annotations: structuredClone(list), sets } : {}));
    return new Promise(resolve => {
      requests.push({ method, url, as: session?.full_name, body: body && JSON.parse(body), reply: (data, status) => resolve(json(data, status)) });
    });
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(userQuery.queryKey, alice);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
// nothing more comes
const quiet = () => act(() => vi.advanceTimersByTimeAsync(50));
const wrapper = ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const open = async options => {
  const { result } = renderHook(() => useInputAnnotations('p', 5, { user: { id: 1 }, ...options }), { wrapper });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  return result;
};
// the n-th request
const sent = async n => {
  await waitFor(() => expect(requests).toHaveLength(n));
  return requests[n - 1];
};
const reply = (request, data, status) => act(async () => { request.reply(data, status); await vi.advanceTimersByTimeAsync(5); });
const says = () => toaster.show.mock.calls.map(([t]) => String(t.message));
const go = task => act(() => { task(); });
const refetch = () => act(async () => { client.refetchQueries({ queryKey: ['input-annotations'] }); await vi.advanceTimersByTimeAsync(20); });

it('label, undo, redo before the first answer: labeled', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  go(() => store.current.undoLast());
  go(() => store.current.redoLast());
  expect(store.current.annotations[0].labels).toEqual(['car']);
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  await reply(await sent(2), on_server(1, { labels: [], version: 3 }));
  await quiet();
  requests[2]?.reply(on_server(1, { labels: ['car'], version: 4 }));
  await waitFor(() => expect(store.current.saving).toBe(false));
  expect(store.current.annotations[0].labels).toEqual(['car']);
});

it('deleted by someone else after we changed it: gone once asked again', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  list = [];
  await refetch();
  expect(store.current.annotations).toEqual([]);
});

it.each([
  ['someone else', { labels: ['van'], updated_by: { id: 2 } }, []],
  ['someone else, only their description', { labels: ['car'], description: 'far', updated_by: { id: 2 } }, [['PATCH', { version: 3, labels: [], project: 'p' }]]],
  ['they, in another tab', { labels: ['van'], updated_by: { id: 1 } }, [['PATCH', { version: 3, labels: [], project: 'p' }]]],
])('undo does not write over what someone else did since. Changed since by: %s', async (_, since, sent_then) => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  list = [on_server(1, { version: 3, ...since })];
  await refetch();
  expect(store.current.annotations[0].labels).toEqual(since.labels);
  go(() => store.current.undoLast());
  await quiet();
  expect(requests.slice(1).map(r => [r.method, r.body])).toEqual(sent_then);
});

it('a change waiting, theirs listed meanwhile: not sent from a version people did not see', async () => {
  const store = await open();
  go(() => store.current.update(1, { description: 'x' }));
  go(() => store.current.update(1, { labels: ['car'] }));
  const first = await sent(1);
  // ours is saved as v2, Bob labels it: v3. That list comes before our answer
  list = [on_server(1, { description: 'x', labels: ['van'], version: 3 })];
  await refetch();
  await reply(first, on_server(1, { description: 'x', version: 2 }));
  const second = await sent(2);
  expect(client.getQueryData(inputAnnotationsKey(5, 'p')).annotations[0].version).toBe(3);
  expect(second.body.version).toBe(2);
});

it('deleted while the server is down; Bob changed it: his change is not deleted unseen', async () => {
  const store = await open();
  go(() => store.current.remove(1));
  await reply(await sent(1), { error: 'down' }, 502);
  list = [on_server(1, { labels: ['from bob'], version: 2 })];
  await refetch();
  act(() => try_now());
  const again = await sent(2);
  expect(again.url).toContain('version=1');
});

it('a conflict says all that was not saved', async () => {
  const store = await open();
  go(() => store.current.update(1, { x: 5, y: 0, w: 20, h: 20 }));
  go(() => store.current.update(1, { labels: ['car'], description: 'why' }));
  await reply(await sent(1), { reason: 'stale_version', annotation: on_server(1, { version: 4 }) }, 409);
  await waitFor(() => expect(store.current.saving).toBe(false));
  expect(says().join()).toContain('labels');
});

it('refused, then saved in another set: with what was said since', async () => {
  const view = renderHook(() => useInputAnnotations('p', 5, { user: { id: 1 }, next_set: () => ({ id: 3, name: 'other' }) }), { wrapper });
  const store = view.result;
  await waitFor(() => expect(store.current.isPending).toBe(false));
  let id;
  go(() => { ({ id } = store.current.create(box)); });
  go(() => store.current.update(id, { labels: ['car'] }, { finishes: true }));
  await reply(await sent(1), { error: 'archived' }, 403);
  await waitFor(() => expect(toaster.show).toHaveBeenCalled());
  const { action } = toaster.show.mock.calls.at(-1)[0];
  go(() => action.onClick());
  expect((await sent(2)).body.labels).toEqual(['car']);
  // refused there too: it's one region, not the two tries
  await reply(requests[1], { error: 'archived too' }, 403);
  await waitFor(() => expect(says().at(-1)).toBe('Could not save the region: archived too'));
});

it('refused, and deleted meanwhile: nobody misses it', async () => {
  const store = await open();
  let id;
  go(() => { ({ id } = store.current.create(box)); });
  go(() => store.current.remove(id));
  await reply(await sent(1), { error: 'archived' }, 403);
  await waitFor(() => expect(store.current.saving).toBe(false));
  await quiet();
  expect([says(), store.current.said, store.current.can_undo]).toEqual([[], null, false]);
});

it('Bob signs in while Alice POST is in flight: her region is not in his list, nor her set in his', async () => {
  const onSaved = vi.fn(), known_sets = annotationGroupsQuery('p').queryKey;
  const store = await open({ onSaved });
  go(() => store.current.create({ ...box, group: OWN_GROUP, labels: ['secret'] }));
  const post = await sent(1);
  session = bob; list = [];
  await act(async () => { await setUser(client, bob); });
  await waitFor(() => expect(store.current.annotations).toEqual([]));
  client.setQueryData(known_sets, { groups: [] });
  // the grid of inputs, with his counts
  client.setQueryData(['inputs', 'p', {}], { pages: [{ inputs: [{ id: 5, annotations: 7 }] }] });
  await reply(post, on_server(100, { labels: ['secret'], created_by: { id: 1 } }));
  expect(store.current.annotations.map(a => a.labels)).toEqual([]);
  expect([client.getQueryData(known_sets).groups, onSaved.mock.calls]).toEqual([[], []]);
  expect(client.getQueryData(['inputs', 'p', {}]).pages[0].inputs[0].annotations).toBe(7);
});

it('someone deleted a region we drew before we knew it was saved: it is not said to be added, nor undone', async () => {
  const store = await open();
  go(() => store.current.create(box));
  await reply(await sent(1), on_server(100, { version: 2, deleted_at: '2026-12-31T10:00:00' }), 200);
  await waitFor(() => expect(store.current.saving).toBe(false));
  expect([store.current.annotations.map(a => a.id), store.current.said, store.current.can_undo]).toEqual([[1], null, false]);
});

// drawn, and its first label: one thing to undo
it.each([
  ['nobody', { labels: ['car'] }, [['DELETE', 'version=2']]],
  ['someone else', { labels: ['van'], version: 3, updated_by: { id: 2 } }, []],
  ['someone else, who says why (bug: their words went with it)', { labels: ['car'], description: 'far', version: 3, updated_by: { id: 2 } }, []],
  ['someone else, and it is as it was again', { labels: ['car'], version: 4, updated_by: { id: 2 } }, [['DELETE', 'version=4']]],
])('undoing a drawing deletes it, unless someone changed it since. Changed by: %s', async (_, since, then) => {
  const store = await open();
  let id;
  go(() => { ({ id } = store.current.create(box)); });
  go(() => store.current.update(id, { labels: ['car'] }, { finishes: true }));
  await reply(await sent(1), on_server(100, { region: { type: 'bbox', ...box } }), 201);
  await reply(await sent(2), on_server(100, { labels: ['car'], version: 2, updated_by: { id: 1 } }));
  list = [on_server(1), on_server(100, { region: { type: 'bbox', ...box }, version: 2, updated_by: { id: 1 }, ...since })];
  await refetch();
  go(() => store.current.undoLast());
  await quiet();
  expect(requests.slice(2).map(r => [r.method, new URL(r.url, 'http://x').search.match(/version=\d+/)[0]])).toEqual(then);
});

it('deleted, undone, then someone else changed it: doing it again leaves it', async () => {
  const store = await open();
  go(() => store.current.remove(1));
  await reply(await sent(1), on_server(1, { version: 2 }));
  go(() => store.current.undoLast());
  await reply(await sent(2), on_server(1, { version: 3 }));
  list = [on_server(1, { labels: ['van'], version: 4, updated_by: { id: 2 } })];
  await refetch();
  go(() => store.current.redoLast());
  await quiet();
  expect(requests).toHaveLength(2);
  expect(store.current.annotations[0].labels).toEqual(['van']);
});

it('a delete refused: there is nothing to undo', async () => {
  const store = await open();
  go(() => store.current.remove(1));
  await reply(await sent(1), { error: 'no' }, 400);
  await waitFor(() => expect(says()).toEqual(['Could not delete the annotation: no']));
  expect([store.current.annotations.length, store.current.can_undo]).toEqual([1, false]);
});

it('copies undone, then done again: brought back, not made again. Where they are is said when it is not here', async () => {
  const store = await open();
  const theirs = { id: 50, group: 3, input: 7, x: 1, y: 2, w: 3, h: 4, labels: ['car'], description: '', version: 1 };
  go(() => { store.current.copyMany([{ input: { id: 7 }, annotation: theirs }, { input: { id: 8 }, annotation: { ...theirs, id: 51, input: 8 } }], { id: 2 }, () => box); });
  await sent(2);
  await reply(requests[0], on_server(100, { input_id: 7 }), 201);
  await reply(requests[1], on_server(101, { input_id: 8 }), 201);
  await waitFor(() => expect(says()).toEqual(['Copied 2 regions, on other inputs']));
  go(() => store.current.undoLast());
  expect(requests).toHaveLength(2);
  toaster.show.mock.calls[0][0].action.onClick();
  await sent(4);
  await reply(requests[2], on_server(100, { input_id: 7, version: 2 }));
  await reply(requests[3], on_server(101, { input_id: 8, version: 2 }));
  await waitFor(() => expect(says().at(-1)).toBe('Undone'));
  go(() => store.current.undos.redo(store.current.undos.last_undone(7)));
  await sent(6);
  expect(requests.slice(2).map(r => `${r.method} ${r.url.split('?')[0]}`)).toEqual([
    'DELETE /api/v1/annotations/100', 'DELETE /api/v1/annotations/101', 'POST /api/v1/annotations/100/restore', 'POST /api/v1/annotations/101/restore',
  ]);
});

it('Ctrl+Z of Bob is not for what Alice did', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['secret'] }));
  await reply(await sent(1), on_server(1, { labels: ['secret'], version: 2 }));
  session = bob;
  await act(async () => { await setUser(client, bob); });
  await quiet();
  expect.soft(store.current.can_undo).toBe(false);
  expect.soft(store.current.said).toBeNull();
  go(() => store.current.undoLast());
  await quiet();
  expect(useUnsavedStore.getState().held).toBe(0);
});

it('a region whose answer got lost is not sent again as the next person', async () => {
  const store = await open();
  go(() => store.current.create({ ...box, labels: ['secret'] }));
  await reply(await sent(1), {}, 502);
  session = bob;
  await act(async () => { client.setQueryData(userQuery.queryKey, bob); });
  await quiet();
  expect(requests.filter(r => r.method === 'POST').map(r => r.as)).toEqual(['Alice']);
});

it('the label field open, their description comes: Enter does not erase it', async () => {
  const label = vi.fn();
  const editor = annotation => ({ selection: { annotation, labeling: { id: 1, key: 1 }, stopLabeling: () => {} }, edit: { label }, labels: { label_keys: { keys: [], recent: [], declared: null } }, file: { media: 'image' } });
  const a = { id: 1, group: 2, labels: ['car'], description: '' };
  const view = render(<RegionLabel project="p" {...editor(a)}/>, { wrapper });
  view.rerender(<RegionLabel project="p" {...editor({ ...a, description: 'theirs', version: 2 })}/>);
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Label' }), { key: 'Enter' });
  expect(label.mock.calls[0][1].description).toBeUndefined();
});

it('what was done on the next input is still said when the one before is saved', async () => {
  const view = renderHook(({ id }) => useInputAnnotations('p', id, { user: { id: 1 } }), { wrapper, initialProps: { id: 5 } });
  const store = view.result;
  await waitFor(() => expect(store.current.isPending).toBe(false));
  go(() => store.current.create({ ...box, labels: ['first'] }));
  view.rerender({ id: 6 });
  await waitFor(() => expect(store.current.isPending).toBe(false));
  go(() => store.current.say('Pasted 2 regions'));
  await reply(await sent(1), on_server(100, { labels: ['first'] }));
  expect(store.current.said?.message).toBe('Pasted 2 regions');
});

it('two changes, the first one is saved: only the last is said, that Ctrl+Z undoes', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  go(() => store.current.update(1, { x: 5, y: 0, w: 20, h: 20 }));
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  expect(store.current.said).toBeNull();
  await reply(await sent(2), on_server(1, { labels: ['car'], region: { type: 'bbox', x: 5, y: 0, ...size }, version: 3 }));
  await waitFor(() => expect(store.current.said?.message).toMatch(/^Moved/));
});

it('a region drawn, another one, then the label of the first: Ctrl+Z takes the label back, not a region', async () => {
  const store = await open();
  let id;
  go(() => { ({ id } = store.current.create(box)); });
  go(() => store.current.create({ ...box, x: 50 }));
  go(() => store.current.update(id, { labels: ['car'] }, { finishes: true }));
  go(() => store.current.undoLast());
  expect(store.current.annotations.map(a => [a.x, a.labels])).toEqual([[1, []], [9, []], [50, []]]);
});

it('the grid of inputs counts them like the server: those of the set filtered by, else of the sets that are not archived', async () => {
  const set = (id, archived) => ({ id, name: `s${id}`, visibility: 'everyone', archived });
  [list, sets] = [[on_server(1), on_server(2), on_server(3), on_server(4, { set_id: 3 })], [set(2, false), set(3, true)]];
  const grids = [{}, { annotation_set: '3' }, { annotation_set: '2' }].map(filters => ['inputs', 'p', filters]);
  for (const grid of grids) client.setQueryData(grid, { pages: [{ inputs: [{ id: 5, annotations: 9 }, { id: 6, annotations: 9 }] }] });
  const store = await open();
  go(() => store.current.remove(1));
  await reply(await sent(1), on_server(1, { version: 2 }));
  expect(grids.map(grid => client.getQueryData(grid).pages[0].inputs.map(i => i.annotations))).toEqual([[2, 9], [1, 9], [2, 9]]);
});

it('undo of a region that is gone does not say Undone', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  list = [];
  await refetch();
  await act(() => store.current.undoLast());
  expect(store.current.said).toBeNull();
});

it('deleted by someone else: what waited behind is not sent without a version', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  const first = await sent(1);
  go(() => store.current.update(1, { labels: ['van'] }));
  list = [];
  await refetch();
  await reply(first, { reason: 'deleted', error: 'This annotation was deleted: restore it first.' }, 409);
  await quiet();
  expect(requests.slice(1).map(r => r.body)).toEqual([]);
});

it('a label refused, then undone: what was there', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['bad'] }));
  go(() => store.current.update(1, { labels: ['good'] }));
  await reply(await sent(1), { error: 'no' }, 400);
  await reply(await sent(2), on_server(1, { labels: ['good'], version: 2 }));
  go(() => store.current.undoLast());
  expect((await sent(3)).body.labels).toEqual([]);
});

it('a conflict, a delete and its undo waiting behind: the delete is not sent', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  go(() => store.current.remove(1));
  go(() => store.current.undoLast());
  await reply(await sent(1), { reason: 'stale_version', annotation: on_server(1, { version: 4, labels: ['theirs'] }) }, 409);
  await quiet();
  expect(requests.slice(1).map(r => r.method)).toEqual([]);
});

it('several relabeled, one changed by someone else since: undoing leaves that one', async () => {
  list = [on_server(1), on_server(2)];
  const store = await open();
  go(() => store.current.relabelMany(list.map(a => ({ input: { id: 5 }, annotation: { ...a, group: 2 } })), () => ['car']));
  await sent(2);
  await reply(requests[0], on_server(1, { labels: ['car'], version: 2 }));
  await reply(requests[1], on_server(2, { labels: ['car'], version: 2 }));
  list = [on_server(1, { labels: ['car'], version: 2 }), on_server(2, { labels: ['van'], version: 3, updated_by: { id: 2 } })];
  await refetch();
  go(() => store.current.undoLast());
  await reply(await sent(3), on_server(1, { version: 3 }));
  await quiet();
  expect(requests.slice(2).map(({ url, body }) => [url, body.labels])).toEqual([['/api/v1/annotations/1', []]]);
  expect(says().at(-1)).toContain('someone changed them meanwhile');
});

it('several relabeled, undone before they are saved: only Undone is said', async () => {
  const store = await open();
  go(() => store.current.relabelMany([{ input: { id: 5 }, annotation: { ...on_server(1), group: 2 } }], () => ['car']));
  const first = await sent(1);
  go(() => store.current.undoLast());
  await reply(first, on_server(1, { labels: ['car'], version: 2 }));
  await reply(await sent(2), on_server(1, { version: 3 }));
  await waitFor(() => expect(store.current.saving).toBe(false));
  await quiet();
  expect(says()).toEqual(['Undone']);
});

it('several deleted, one changed by someone else: says why that one is still there', async () => {
  list = [on_server(1), on_server(2)];
  const store = await open();
  go(() => { store.current.removeMany(list.map(a => ({ input: { id: 5 }, annotation: { ...a, group: 2 } }))); });
  await sent(2);
  list = [on_server(1, { version: 2, updated_by: { id: 2 } })];
  await reply(requests[0], { reason: 'stale_version', annotation: list[0] }, 409);
  await reply(requests[1], on_server(2, { version: 2 }));
  await waitFor(() => expect(says()).toEqual(['Deleted 1 region. Not the other 1: someone changed them meanwhile']));
  // only what was done is undone
  go(() => store.current.undoLast());
  await reply(await sent(3), on_server(2, { version: 3 }));
  await waitFor(() => expect(says().at(-1)).toBe('Undone'));
  expect(requests[2].url).toContain('/annotations/2/restore');
});

it('deleted then brought back: a list asked before shows neither without it, nor as it was before', async () => {
  const store = await open();
  go(() => store.current.update(1, { labels: ['car'] }));
  await reply(await sent(1), on_server(1, { labels: ['car'], version: 2 }));
  go(() => store.current.remove(1));
  await reply(await sent(2), on_server(1, { labels: ['car'], version: 3 }));
  go(() => store.current.undoLast());
  await sent(3);
  // (`list` is still the first one)
  await refetch();
  expect(store.current.annotations.map(a => a.labels)).toEqual([['car']]);
});

it('several deleted, one changed by someone else: undone and done again before all are answered, theirs is not deleted', async () => {
  list = [on_server(1), on_server(2)];
  const store = await open();
  go(() => { store.current.removeMany(list.map(a => ({ input: { id: 5 }, annotation: { ...a, group: 2 } }))); });
  await sent(2);
  const theirs = on_server(1, { labels: ['van'], version: 2, updated_by: { id: 2 } });
  await reply(requests[0], { reason: 'stale_version', annotation: theirs }, 409);
  go(() => store.current.undoLast());
  go(() => store.current.redoLast());
  await reply(requests[1], on_server(2, { version: 2 }));
  await quiet();
  expect(requests.slice(2).filter(({ url }) => url.includes('/annotations/1'))).toEqual([]);
  expect(store.current.annotations.map(a => a.labels)).toEqual([['van']]);
});
