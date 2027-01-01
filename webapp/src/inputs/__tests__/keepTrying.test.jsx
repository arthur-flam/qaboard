/**
 * What people mark is kept, and sent again, while the server doesn't answer.
 * Run with: cd webapp && npm test -- keepTrying
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { HttpError } from '../../api/http';
import { keep_trying, try_now, useUnsavedStore } from '../keepTrying';
import { inputAnnotationsQuery, signed_in_as_another, signed_in_as_header } from '../annotations';
import { useInputAnnotations } from '../useAnnotations';
import { usePersonStore } from '../../hooks/person';
import { logged_out_user, setUser, userQuery } from '../../api/queries';
import { toaster } from '../../toaster';
import { pending_annotations } from '../pendingAnnotations';
import { usePicked } from '../picked';

const failure = status => new HttpError({ status, statusText: '', data: { error: 'Restarting.' }, headers: new Headers() });
const closing = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

afterEach(() => vi.unstubAllGlobals());

test('tries again later, or now, and says why', async () => {
  vi.useFakeTimers();
  const answers = [failure(502), failure(500), new TypeError('Failed to fetch')];
  const task = vi.fn(async () => { if (answers.length) throw answers.shift(); return 'saved'; });
  const saved = keep_trying(task);
  await vi.advanceTimersByTimeAsync(0);
  expect(useUnsavedStore.getState()).toEqual({ waiting: 1, why: 'Restarting.', held: 0 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(task).toHaveBeenCalledTimes(2);
  try_now();
  await vi.advanceTimersByTimeAsync(0);
  expect(useUnsavedStore.getState().why).toBe("QA-Board doesn't answer.");
  window.dispatchEvent(new Event('online'));
  expect(await saved).toBe('saved');
  expect(task).toHaveBeenCalledTimes(4);
  expect(useUnsavedStore.getState()).toEqual({ waiting: 0, why: '', held: 0 });
});

test('waits longer each time', async () => {
  vi.useFakeTimers();
  const at = [], start = Date.now();
  keep_trying(async () => { at.push((Date.now() - start) / 1000); throw failure(502); });
  await vi.advanceTimersByTimeAsync(100_000);
  expect(at).toEqual([0, 1, 3, 7, 15, 30, 60, 90]);
});

test("what's refused isn't tried again", async () => {
  const task = vi.fn(async () => { throw failure(403); });
  await expect(keep_trying(task)).rejects.toThrow('403');
  expect(task).toHaveBeenCalledOnce();
  expect(useUnsavedStore.getState().waiting).toBe(0);
});

test('a region drawn stays, with its label; it is not made twice when only the answer was lost', async () => {
  const annotations = [];
  let down = true;
  const answer = (method, body) => {
    const made = method === 'POST' && annotations.find(a => a.public_id === body.public_id);
    if (made) return made;
    if (method === 'POST') annotations.push({ id: 100 + annotations.length, set_id: 2, input_id: 5, labels: [], version: 1, can_edit: true, created_by: { id: 1 }, ...body });
    if (method === 'PATCH') Object.assign(annotations[0], { labels: body.labels, version: 2 });
    return method === 'GET' ? { annotations, sets: [], image_width: null, image_height: null } : annotations.at(-1);
  };
  vi.stubGlobal('fetch', vi.fn(async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const data = answer(method, init.body ? JSON.parse(init.body) : undefined);
    // the server did it, then the proxy gave up
    if (down && method !== 'GET') return new Response('<html>Bad gateway</html>', { status: 502 });
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  }));
  const client = new QueryClient();
  client.setQueryData(userQuery.queryKey, { ...logged_out_user, is_logged: true, user_id: 1 });
  const { result } = renderHook(() => useInputAnnotations('p', 5, { user: { id: 1 } }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await waitFor(() => expect(result.current.isPending).toBe(false));
  let id;
  act(() => { ({ id } = result.current.create({ group: 2, x: 1, y: 2, w: 3, h: 4, image_width: 10, image_height: 10, labels: [] })); });
  act(() => { result.current.update(id, { labels: ['car'] }); });
  await waitFor(() => expect(useUnsavedStore.getState().waiting).toBe(1));
  expect(result.current.annotations).toMatchObject([{ x: 1, labels: ['car'] }]);
  expect(result.current.saving).toBe(true);
  down = false;
  act(() => try_now());
  await waitFor(() => expect(result.current.saving).toBe(false));
  expect(annotations).toMatchObject([{ id: 100, labels: ['car'] }]);
  expect(result.current.annotations).toMatchObject([{ id: 100, labels: ['car'] }]);
});

describe('someone else signs in, in the same tab', () => {
  const person = (user_id, user_name) => ({ ...logged_out_user, is_logged: true, user_id, user_name, full_name: user_name });
  const alice = person(1, 'Alice'), bob = person(2, 'Bob');
  // who the browser's session is for, and what was made as whom
  let session, made, client;
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const wrapper = ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  beforeEach(() => {
    [session, made] = [alice, []];
    vi.spyOn(toaster, 'show').mockImplementation(() => '');
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(userQuery.queryKey, alice);
    vi.stubGlobal('fetch', vi.fn(async (url, { method = 'GET', body, headers } = {}) => {
      if (url.includes('/user/me')) return json(session ? { ...session, is_authenticated: true } : { is_authenticated: false });
      if (method === 'GET') return json({ annotations: [], sets: [] });
      if (!session) return json({ error: 'Sign in.' }, 401);
      if (headers[signed_in_as_header] !== String(session.user_id)) return json({ error: 'Someone else signed in.', reason: signed_in_as_another }, 409);
      made.push([session.user_name, JSON.parse(body).labels]);
      return json({ id: 9, set_id: 2, input_id: 5, version: 1, created_by: { id: session.user_id }, ...JSON.parse(body) });
    }));
  });
  afterEach(() => vi.restoreAllMocks());
  const draw = async () => {
    const { result, unmount } = renderHook(() => ({ store: useInputAnnotations('p', 5, { user: { id: 1 } }), ticks: usePicked('p') }), { wrapper });
    await waitFor(() => expect(result.current.store.isPending).toBe(false));
    session = null;
    act(() => { result.current.store.create({ group: 2, x: 1, y: 2, w: 3, h: 4, image_width: 10, image_height: 10, labels: ['secret'] }); });
    await waitFor(() => expect(useUnsavedStore.getState().waiting).toBe(1));
    act(() => result.current.ticks.add([{ input: { id: 7 }, annotation: { id: 70, labels: [] } }]));
    return { result, unmount };
  };
  const sign_in = async who => {
    session = who;
    await act(async () => { await setUser(client, who); try_now(); });
  };

  test("what isn't saved is never sent as them, nor shown to them: it waits for who made it", async () => {
    const { result } = await draw();
    await act(async () => { await setUser(client, logged_out_user); });
    // the session expired: it's still there
    expect(result.current.store.annotations).toMatchObject([{ labels: ['secret'] }]);
    // and said to be theirs to save, once they sign in
    await act(async () => try_now());
    await waitFor(() => expect(useUnsavedStore.getState()).toEqual({ waiting: 1, held: 0, why: "You're signed out." }));
    await sign_in(bob);
    await waitFor(() => expect(useUnsavedStore.getState()).toMatchObject({ waiting: 0, held: 1 }));
    expect(made).toEqual([]);
    expect([result.current.store.annotations, result.current.store.saving, result.current.ticks.picked]).toEqual([[], false, []]);
    expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Not saved: 1 change of Alice. Nothing is sent as you: it waits in this tab until they sign in again, and is lost if the tab is closed.' }), 'changes-held');
    expect(closing()).toBe(true);
    await sign_in(alice);
    await waitFor(() => expect(made).toEqual([['Alice', ['secret']]]));
    expect(result.current.ticks.picked).toHaveLength(1);
    await waitFor(() => expect(useUnsavedStore.getState()).toMatchObject({ waiting: 0, held: 0 }));
  });

  test('in another tab: this one asks who it is before it sends again', async () => {
    client.setQueryData(['trends'], {});
    await draw();
    session = bob;
    act(() => try_now());
    await waitFor(() => expect(useUnsavedStore.getState().held).toBe(1));
    expect(made).toEqual([]);
    // the rest of the page is theirs now
    expect(client.getQueryState(['trends']).isInvalidated).toBe(true);
    session = alice;
    act(() => try_now());
    await waitFor(() => expect(made).toEqual([['Alice', ['secret']]]));
  });

  test("in another tab, and this one doesn't know: the server refuses it, it waits, and who is there now is told", async () => {
    const { result } = renderHook(() => useInputAnnotations('p', 5, { user: { id: 1 } }), { wrapper });
    await waitFor(() => expect(result.current.isPending).toBe(false));
    session = bob;
    act(() => { result.current.create({ group: 2, x: 1, y: 2, w: 3, h: 4, image_width: 10, image_height: 10, labels: ['secret'] }); });
    await waitFor(() => expect(useUnsavedStore.getState().waiting).toBe(1));
    act(() => try_now());
    await waitFor(() => expect(useUnsavedStore.getState()).toMatchObject({ waiting: 0, held: 1 }));
    expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/^Not saved: 1 change of Alice/) }), 'changes-held');
    expect([made, result.current.annotations]).toEqual([[], []]);
    await sign_in(alice);
    await waitFor(() => expect(made).toEqual([['Alice', ['secret']]]));
  });

  test('once they signed out, nobody sees it', async () => {
    const { result } = await draw();
    await act(async () => { client.setQueryData(userQuery.queryKey, logged_out_user); usePersonStore.setState({ id: '' }); });
    await waitFor(() => expect(result.current.store.annotations).toEqual([]));
    expect(result.current.ticks.picked).toEqual([]);
    act(() => try_now());
    await waitFor(() => expect(useUnsavedStore.getState().held).toBe(1));
    expect(toaster.show).not.toHaveBeenCalledWith(expect.anything(), 'changes-held');
    // the next person is told
    await sign_in(bob);
    await waitFor(() => expect(toaster.show).toHaveBeenCalledWith(expect.anything(), 'changes-held'));
    expect(made).toEqual([]);
    // once, not at each try
    toaster.show.mockClear();
    await act(async () => try_now());
    expect(toaster.show).not.toHaveBeenCalled();
  });

  test('those on their way, or waiting for their turn behind others, are not saved as the next person either', async () => {
    const pending = pending_annotations(client, 'p', '1');
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const answer = fetch.getMockImplementation();
    const asked = [];
    fetch.mockImplementation(async (url, init = {}) => {
      if (init.method === 'PATCH') { asked.push(url); await gate; }
      return answer(url, init);
    });
    for (let id = 1; id <= 8; id++) pending.change(5, id, { labels: [`${id}`] });
    await waitFor(() => expect(asked).toHaveLength(6));
    session = bob;
    release();
    await waitFor(() => expect(useUnsavedStore.getState().waiting).toBe(8));
    act(() => try_now());
    await waitFor(() => expect(useUnsavedStore.getState().held).toBe(8));
    expect(toaster.show).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringMatching(/^Not saved: 8 changes of Alice\. /) }), 'changes-held');
    expect(made).toEqual([]);
  });

  test('signed in again: what waited is sent at once', async () => {
    vi.useFakeTimers();
    session = null;
    pending_annotations(client, 'p', '1').change(5, 9, { labels: ['x'] });
    // the second try asks who it is: nobody
    await vi.advanceTimersByTimeAsync(1010);
    expect(made).toEqual([]);
    session = alice;
    setUser(client, alice);
    await vi.advanceTimersByTimeAsync(10);
    expect(made).toEqual([['Alice', ['x']]]);
  });

  test('queued before they signed in, and not tried yet: not sent either', async () => {
    const pending = pending_annotations(client, 'p', '1');
    client.setQueryData(userQuery.queryKey, bob);
    session = bob;
    pending.change(5, 9, { labels: ['x'] });
    await waitFor(() => expect(useUnsavedStore.getState().held).toBe(1));
    expect(made).toEqual([]);
  });
});

test('several together: what people see is changed, not the older copy of a file they opened before', async () => {
  const on_server = { id: 1, set_id: 2, input_id: 5, region: { type: 'bbox', x: 0, y: 0, w: 20, h: 20 }, labels: ['truck'], version: 2, can_edit: true, created_by: { id: 1 } };
  const patches = [];
  vi.stubGlobal('fetch', vi.fn(async (_url, { method = 'GET', body } = {}) => {
    if (method === 'PATCH') patches.push(JSON.parse(body));
    const answer = method === 'GET' ? { annotations: [{ ...on_server, version: 1, labels: ['car'] }], sets: [] } : { ...on_server, version: 3, labels: patches.at(-1).labels };
    return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } });
  }));
  const client = new QueryClient();
  await client.fetchQuery(inputAnnotationsQuery(5, 'p'));
  const { result } = renderHook(() => useInputAnnotations('p', undefined, { user: { id: 1 } }), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  const shown = { ...pending_annotations(client, 'p').find(5, 1), version: 2, labels: ['truck'] };
  await act(async () => { await result.current.relabelMany([{ input: { id: 5 }, annotation: shown }], a => [...a.labels, 'night']); });
  expect(patches).toMatchObject([{ version: 2, labels: ['truck', 'night'] }]);
});
