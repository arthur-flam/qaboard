/**
 * What people did to annotations and the server hasn't said yet (pendingAnnotations.js): each request is answered when the test says, in
 * the order it says, so that answers cross.
 */
import { QueryClient, QueryObserver } from '@tanstack/react-query';

import { annotationGroupsQuery, inputAnnotationsKey, inputAnnotationsQuery, is_saved_id, OWN_GROUP } from '../annotations';
import { pending_annotations } from '../pendingAnnotations';
import { try_now } from '../keepTrying';

const alice = { id: 1, user_name: 'alice', full_name: 'Alice A' };
const box = (x, fields) => ({ group: 2, x, y: 0, w: 20, h: 20, image_width: 100, image_height: 100, labels: [], ...fields });
const annotation = (id, x, fields = {}) => ({
  id, set_id: 2, input_id: 5, region: { type: 'bbox', x, y: 0, w: 20, h: 20, image_width: 100, image_height: 100 }, labels: [], version: 1, can_edit: true, created_by: alice, ...fields,
});

let requests, client, pending;
// the oldest request not answered yet, that is `method`
const asked = async method => {
  await vi.waitFor(() => expect(requests.some(r => r.method === method)).toBe(true));
  const index = requests.findIndex(r => r.method === method);
  return requests.splice(index, 1)[0];
};
const answer = async (method, status, data) => {
  const request = await asked(method);
  if (status === null) request.fail(new TypeError('Failed to fetch'));
  else request.reply(new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } }));
  return request;
};
const list = (...annotations) => ({ annotations, sets: [{ id: 2, name: 'review' }] });
const ids = () => pending.annotations(5).map(a => a.id);
const labels = () => pending.annotations(5).map(a => a.labels.join());
const load = async (...annotations) => {
  const loaded = client.fetchQuery({ ...inputAnnotationsQuery(5, 'p'), staleTime: 0 });
  await answer('GET', 200, list(...annotations));
  await loaded;
};
const refetch = (input_id = 5) => client.fetchQuery({ ...inputAnnotationsQuery(input_id, 'p'), staleTime: 0 });

beforeEach(async () => {
  requests = [];
  vi.stubGlobal('fetch', vi.fn((url, init = {}) => new Promise((reply, fail) => {
    // (when the server doesn't answer, the app also asks whether it's there)
    if (url.includes('/annotations')) requests.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined, reply, fail });
  })));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  pending = pending_annotations(client, 'p');
});
afterEach(() => {
  client.clear();
  vi.unstubAllGlobals();
});

describe('answers that cross changes', () => {
  it('the list asked before a change, and answered after it: what people did stays', async () => {
    await load(annotation(1, 0), annotation(2, 50));
    const late = refetch();
    const old = await asked('GET');
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const labeled = pending.change(5, 1, { labels: ['car'] });
    const erased = pending.erase(5, 2);
    expect(ids()).toEqual([1, id]);
    old.reply(new Response(JSON.stringify(list(annotation(1, 0), annotation(2, 50))), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await late;
    expect(ids()).toEqual([1, id]);
    expect(labels()).toEqual(['car', '']);

    // saved, while another list asked before is on its way
    const later = refetch();
    const old_too = await asked('GET');
    await answer('POST', 201, annotation(100, 10));
    await answer('PATCH', 200, annotation(1, 0, { labels: ['car'], version: 2 }));
    await answer('DELETE', 200, annotation(2, 50, { version: 2 }));
    await Promise.all([saving, labeled, erased]);
    old_too.reply(new Response(JSON.stringify(list(annotation(1, 0), annotation(2, 50))), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await later;
    expect(ids()).toEqual([1, 100]);
    expect(labels()).toEqual(['car', '']);
    expect(pending.keyOf(id)).toBe(100);
    // asked after: it's the server's word. Someone deleted one, and brought the other back
    await load(annotation(1, 0, { labels: ['car'], version: 2 }), annotation(2, 50, { version: 3 }));
    expect(ids()).toEqual([1, 2]);
  });

  it('a list that has the region being made shows it once', async () => {
    await load();
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const post = await asked('POST');
    await load(annotation(100, 10, { public_id: post.body.public_id }));
    expect(ids()).toEqual([id]);
    post.reply(new Response(JSON.stringify(annotation(100, 10)), { status: 201, headers: { 'Content-Type': 'application/json' } }));
    await saving;
    expect(ids()).toEqual([100]);
  });

  it('an answer that got lost: the region is not made twice, even when the page listed it meanwhile', async () => {
    await load(annotation(1, 10));
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const { public_id } = (await answer('POST', null)).body;
    expect(is_saved_id(public_id)).toBe(true);
    await load(annotation(1, 10), annotation(100, 10, { public_id }));
    // not the one that was already there
    expect(ids()).toEqual([1, id]);
    await vi.waitFor(() => { try_now(); expect(requests.length).toBeGreaterThan(0); });
    // the server knows it by the same public id
    expect((await answer('POST', 200, annotation(100, 10, { public_id }))).body.public_id).toBe(public_id);
    expect((await saving).saved.id).toBe(100);
    expect(ids()).toEqual([1, 100]);
    expect(requests).toEqual([]);
  });

  // what we did meanwhile was on the region as we made it
  const lost = async () => {
    await load();
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const labeled = pending.change(5, id, { labels: ['car'] });
    await answer('POST', null);
    await vi.waitFor(() => { try_now(); expect(requests.length).toBeGreaterThan(0); });
    return { saving, labeled };
  };

  it('an answer that got lost, and someone moved the region before it was sent again: theirs stays', async () => {
    const { saving, labeled } = await lost();
    await answer('POST', 200, annotation(100, 70, { version: 2 }));
    await saving;
    expect((await answer('PATCH', 409, { reason: 'stale_version', annotation: annotation(100, 70, { version: 2 }) })).body.version).toBe(1);
    await expect(labeled).rejects.toMatchObject({ dropped: { changes: { labels: ['car'] } } });
    expect(pending.annotations(5)).toMatchObject([{ id: 100, x: 70, labels: [] }]);
  });

  it("an answer that got lost, and someone deleted the region before it was sent again: it doesn't come back", async () => {
    const { saving, labeled } = await lost();
    await answer('POST', 200, annotation(100, 10, { version: 2, deleted_at: '2026-12-31T10:00:00' }));
    await saving;
    expect(ids()).toEqual([]);
    await answer('PATCH', 409, { reason: 'deleted', error: 'This annotation was deleted: restore it first.' });
    await expect(labeled).rejects.toMatchObject({ dropped: { changes: { labels: ['car'] } } });
    expect(ids()).toEqual([]);
    expect(pending.store.getState()).toMatchObject({ added: {}, changes: {}, saving: 0 });
  });

  it('an answer that got lost, someone deleted the region, and we undid it then did it again: it shows, and comes back', async () => {
    await load();
    const { id, saving } = pending.make(5, box(10), { user: alice });
    await answer('POST', null);
    const was = pending.find(5, id);
    const erased = pending.erase(5, id), back = pending.bring_back(5, was);
    await vi.waitFor(() => { try_now(); expect(requests.length).toBeGreaterThan(0); });
    await answer('POST', 200, annotation(100, 10, { version: 2, deleted_at: '2026-12-31T10:00:00' }));
    await saving;
    expect(ids()).toEqual([100]);
    await answer('DELETE', 409, { reason: 'already_deleted', annotation: annotation(100, 10, { version: 2 }) });
    await erased;
    expect((await answer('POST', 200, annotation(100, 10, { version: 3 }))).body.version).toBe(2);
    await back;
    expect(ids()).toEqual([100]);
  });

  it("someone else's version that people saw is what they change: no conflict", async () => {
    await load(annotation(1, 0));
    const first = pending.change(5, 1, { labels: ['car'] });
    await answer('PATCH', 200, annotation(1, 0, { labels: ['car'], version: 2 }));
    await first;
    await load(annotation(1, 40, { labels: ['car'], version: 5, description: 'theirs' }));
    const second = pending.change(5, 1, { labels: ['van'] });
    const { body } = await answer('PATCH', 200, annotation(1, 40, { labels: ['van'], version: 6 }));
    // the server keeps what isn't sent: their description
    expect(body).toEqual({ version: 5, labels: ['van'], project: 'p' });
    await second;
  });

  it("an older answer, after we saw someone else's version in another list: theirs stays", async () => {
    await load(annotation(1, 0));
    const before = client.getQueryState(inputAnnotationsKey(5, 'p')).dataUpdatedAt;
    await new Promise(resolve => { setTimeout(resolve, 3); });
    const first = pending.change(5, 1, { labels: ['car'] });
    const patch = await asked('PATCH');
    pending.adopt(5, { ...pending.find(5, 1), labels: ['theirs'], version: 3 });
    patch.reply(new Response(JSON.stringify(annotation(1, 0, { labels: ['car'], version: 2 }))));
    await first;
    expect(pending.find(5, 1)).toMatchObject({ labels: ['theirs'], version: 3 });
    // what was saved doesn't make the list more recent: the gallery says "deleted" of what a list more recent than its own doesn't have (useLatest.js)
    expect(client.getQueryState(inputAnnotationsKey(5, 'p')).dataUpdatedAt).toBe(before);
  });

  it("a real conflict: theirs shows, and what waited behind ours isn't sent", async () => {
    await load(annotation(1, 0));
    const moved = pending.change(5, 1, { x: 5, y: 0, w: 20, h: 20 });
    const labeled = pending.change(5, 1, { labels: ['car'] });
    await answer('PATCH', 409, { reason: 'stale_version', annotation: annotation(1, 70, { version: 4 }) });
    await expect(moved).rejects.toThrow('status code');
    expect(await labeled).toBeNull();
    expect(pending.annotations(5)[0]).toMatchObject({ x: 70, labels: [], version: 4 });
    expect(requests).toEqual([]);
  });

  it("a delete behind a conflict isn't sent: it would delete what they did", async () => {
    await load(annotation(1, 0));
    const moved = pending.change(5, 1, { x: 5, y: 0, w: 20, h: 20 });
    const erased = pending.erase(5, 1);
    await answer('PATCH', 409, { reason: 'stale_version', annotation: annotation(1, 70, { version: 4 }) });
    await expect(moved).rejects.toThrow('status code');
    expect(await erased).toBeNull();
    expect(pending.annotations(5)[0]).toMatchObject({ x: 70, version: 4 });
    expect(requests).toEqual([]);
  });

  it('browsers ask before they close the page while something is being saved', async () => {
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await load();
    expect(leave()).toBe(false);
    const { saving } = pending.make(5, box(10), { user: alice });
    expect(leave()).toBe(true);
    await answer('POST', 201, annotation(100, 10));
    await saving;
    await vi.waitFor(() => expect(leave()).toBe(false));
  });
});

describe('undone and done again while the server answers', () => {
  it('drawn, undone, done again before it has an id: it stays', async () => {
    await load();
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const was = pending.find(5, id);
    const erased = pending.erase(5, id);
    expect(ids()).toEqual([]);
    const back = pending.bring_back(5, was);
    expect(ids()).toEqual([id]);
    await answer('POST', 201, annotation(100, 10));
    await saving;
    expect(ids()).toEqual([100]);
    // one after the other, with the server's id
    expect((await answer('DELETE', 200, annotation(100, 10, { version: 2 }))).url).toContain('/annotations/100');
    await erased;
    expect(ids()).toEqual([100]);
    await answer('POST', 200, annotation(100, 10, { version: 3 }));
    await back;
    expect(ids()).toEqual([100]);
    // and it's changed from the version it has now
    const labeled = pending.change(5, id, { labels: ['car'] });
    expect((await answer('PATCH', 200, annotation(100, 10, { labels: ['car'], version: 4 }))).body.version).toBe(3);
    await labeled;
    expect(labels()).toEqual(['car']);
  });

  it('deleted, then brought back twice (its answer got lost): it is back', async () => {
    await load(annotation(1, 0));
    const was = pending.find(5, 1);
    const erased = pending.erase(5, 1);
    await answer('DELETE', 200, annotation(1, 0, { version: 2 }));
    await erased;
    const back = pending.bring_back(5, was);
    // at once: the change undone after it finds it
    expect(ids()).toEqual([1]);
    const { body } = await answer('POST', 409, { reason: 'not_deleted', annotation: annotation(1, 0, { version: 3 }) });
    // what it was deleted at: done late by the server, it can't undo another delete
    expect(body.version).toBe(2);
    expect(await back).toMatchObject({ id: 1, version: 3 });
    expect(pending.find(5, 1).version).toBe(3);
  });

  it("brought back by someone else, the server doesn't say at which version: it's asked", async () => {
    await load(annotation(1, 0));
    const was = pending.find(5, 1);
    const erased = pending.erase(5, 1);
    await answer('DELETE', 200, annotation(1, 0, { version: 2 }));
    await erased;
    const opened = new QueryObserver(client, { ...inputAnnotationsQuery(5, 'p'), staleTime: Infinity }).subscribe(() => {});
    const back = pending.bring_back(5, was);
    await answer('POST', 409, { reason: 'not_deleted' });
    await answer('GET', 200, list(annotation(1, 0, { version: 3 })));
    await back;
    expect(pending.find(5, 1).version).toBe(3);
    opened();
  });

  it("someone else changed it then deleted it before we did: undoing doesn't bring back what they did", async () => {
    await load(annotation(1, 0));
    const was = pending.find(5, 1);
    const erased = pending.erase(5, 1);
    await answer('DELETE', 409, { reason: 'already_deleted', annotation: annotation(1, 70, { version: 3 }) });
    expect(await erased).toBe(1);
    const back = pending.bring_back(5, was);
    expect((await answer('POST', 409, { reason: 'stale_version', annotation: annotation(1, 70, { version: 3 }) })).body.version).toBe(1);
    await expect(back).rejects.toThrow('status code');
    expect(ids()).toEqual([]);
  });

  it("couldn't be made: nothing is left, what waited for it isn't sent", async () => {
    await load();
    const { id, saving } = pending.make(5, box(10), { user: alice });
    const labeled = pending.change(5, id, { labels: ['car'] });
    const erased = pending.erase(5, id);
    await answer('POST', 403, { error: 'no' });
    await expect(saving).rejects.toThrow('status code');
    expect([await labeled, await erased]).toEqual([null, null]);
    expect(ids()).toEqual([]);
    expect(requests).toEqual([]);
    expect(pending.store.getState()).toMatchObject({ added: {}, changes: {}, deleted: {}, saving: 0 });
  });

  it("couldn't be deleted, or brought back: it's as it was", async () => {
    await load(annotation(1, 0));
    const was = pending.find(5, 1);
    // (once deleted and brought back: that's over)
    const undone = [pending.erase(5, 1), pending.bring_back(5, was)];
    await answer('DELETE', 200, annotation(1, 0, { version: 2 }));
    await answer('POST', 200, annotation(1, 0, { version: 3 }));
    await Promise.all(undone);
    const refused = pending.erase(5, 1);
    await answer('DELETE', 403, { error: 'no' });
    // undone meanwhile, and that's refused too: it's still there
    const not_back = pending.bring_back(5, was);
    await expect(refused).rejects.toThrow('status code');
    await answer('POST', 403, { error: 'no' });
    await expect(not_back).rejects.toThrow('status code');
    expect(ids()).toEqual([1]);
    const listed = refetch();
    await vi.waitFor(() => expect(requests.map(r => r.method)).toEqual(['GET']));
    const erased = pending.erase(5, 1);
    await answer('DELETE', 200, annotation(1, 0, { version: 2 }));
    await erased;
    const back = pending.bring_back(5, was);
    // a list asked before it was deleted
    await answer('GET', 200, list(annotation(1, 0)));
    await listed;
    await answer('POST', 403, { error: 'no' });
    await expect(back).rejects.toThrow('status code');
    expect(ids()).toEqual([]);
  });
});

it('the first region makes their set: those drawn meanwhile are in it too, and it is told once', async () => {
  client.setQueryData(annotationGroupsQuery('p').queryKey, { groups: [] });
  await load();
  const one = pending.make(5, box(10, { group: OWN_GROUP }), { user: alice, own_set_name: 'alice/annotations' });
  const two = pending.make(5, box(40, { group: OWN_GROUP }), { user: alice, own_set_name: 'alice/annotations' });
  await answer('POST', 201, annotation(100, 10, { set_id: 7 }));
  expect((await one.saving).made).toMatchObject({ id: 7 });
  expect(pending.annotations(5).map(a => a.group)).toEqual([7, 7]);
  await answer('POST', 201, annotation(101, 40, { set_id: 7 }));
  expect((await two.saving).made).toBeNull();
});

it('ticked on an input that nobody opened: relabeled twice at once, both are kept', async () => {
  const ticked = { id: 9, group: 2, labels: ['a'], description: '', color: null, version: 3, x: 0, y: 0, w: 1, h: 1 };
  pending.adopt(6, ticked);
  const one = pending.change(6, 9, { labels: ['a', 'b'] });
  expect(pending.find(6, 9).labels).toEqual(['a', 'b']);
  const two = pending.change(6, 9, { labels: ['a', 'b', 'c'] });
  expect((await answer('PATCH', 200, annotation(9, 0, { input_id: 6, labels: ['a', 'b'], version: 4 }))).body.version).toBe(3);
  expect((await answer('PATCH', 200, annotation(9, 0, { input_id: 6, labels: ['a', 'b', 'c'], version: 5 }))).body.version).toBe(4);
  await Promise.all([one, two]);
  expect(pending.find(6, 9).labels).toEqual(['a', 'b', 'c']);
  // the list it wasn't in isn't made up
  expect(client.getQueryData(inputAnnotationsKey(6, 'p'))).toBeUndefined();
});

it('deleted, and still ticked in the gallery: it stays deleted once its input is opened', async () => {
  const ticked = { id: 9, group: 2, labels: ['a'], description: '', color: null, version: 3, x: 0, y: 0, w: 1, h: 1 };
  pending.adopt(6, ticked);
  const erased = pending.erase(6, 9);
  await answer('DELETE', 200, annotation(9, 0, { input_id: 6, version: 4 }));
  await erased;
  const opened = refetch(6);
  const get = await asked('GET');
  pending.adopt(6, ticked);
  get.reply(new Response(JSON.stringify(list())));
  await opened;
  expect(pending.annotations(6)).toEqual([]);
});

it('a few requests at a time', async () => {
  await load(...Array.from({ length: 20 }, (_, i) => annotation(i + 1, i)));
  const all = Array.from({ length: 20 }, (_, i) => pending.change(5, i + 1, { labels: ['car'] }));
  expect(new Set(labels())).toEqual(new Set(['car']));
  await vi.waitFor(() => expect(requests).toHaveLength(6));
  for (let i = 0; i < 20; i++) {
    const { url, body, reply } = await asked('PATCH');
    const id = Number(url.split('/')[4].split('?')[0]);
    reply(new Response(JSON.stringify(annotation(id, id - 1, { labels: ['car'], version: body.version + 1 })), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  }
  await Promise.all(all);
  expect(pending.store.getState()).toMatchObject({ changes: {}, saving: 0 });
});
