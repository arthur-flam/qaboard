/**
 * What people do to annotations, at random (useAnnotations.js, pendingAnnotations.js, keepTrying.js): they draw, move, label, delete, undo and
 * redo, while answers are late, get lost or never come, others change the same regions, and people sign out and in. Whatever happens, what they
 * did is saved once, as them, or they're told; and nothing of what others did goes away unless they saw it.
 * Each seed is a story: a failure prints the shortest one. More of them: ANNOTATION_SEEDS=1000 npx vitest run annotationsModel
 */
import process from 'node:process';

import { act, renderHook } from '@testing-library/react';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';

import { is_saved_id } from '../annotations';
import { useInputAnnotations } from '../useAnnotations';
import { pending_annotations } from '../pendingAnnotations';
import { try_now } from '../keepTrying';
import { toaster } from '../../toaster';
import { logged_out_user, setUser, userQuery } from '../../api/queries';

// What comes shows at once, not a timer later: people act on what they see
notifyManager.setScheduler(queueMicrotask);

const SEEDS = Number(process.env.ANNOTATION_SEEDS ?? 40), FROM = Number(process.env.ANNOTATION_FROM ?? 1), STEPS = 18;

const person = (user_id, name) => ({ ...logged_out_user, is_logged: true, user_id, user_name: name, full_name: name });
const alice = person(1, 'Alice'), bob = person(2, 'Bob');
const SET = { id: 2, name: 'review', mine: true, can_edit: true, archived: false };
const size = { w: 20, h: 20, image_width: 1000, image_height: 1000 };

// mulberry32: the same numbers for a seed, everywhere
const numbers = seed => {
  let state = Math.imul(seed, 2654435761);
  return () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// A server with its annotations, that answers when it can. `refuses`: sometimes
const make_server = (random, { refuses }) => {
  const server = { annotations: new Map(), session: alice, calm: true, writes: [], story: [], known: new Map() };
  let next = 100;
  const copy = a => structuredClone(a);
  server.add = (x, labels, by = alice, public_id = `here${next}`) => {
    const a = {
      id: next++, public_id, set_id: 2, input_id: 5, region: { type: 'bbox', x, y: 0, ...size }, labels, description: '', version: 1, can_edit: true,
      created_by: { id: by.user_id }, updated_by: { id: by.user_id },
    };
    server.annotations.set(a.id, a);
    return a;
  };
  server.live = () => [...server.annotations.values()].filter(a => !a.deleted);
  // `as`: who the browser says is signed in
  const answer = (method, path, params, body, who, as) => {
    if (path.includes('/user/me')) return [200, who ? { ...who, is_authenticated: true } : { is_authenticated: false }];
    if (method === 'GET') return [200, { annotations: path.startsWith('/api/v1/inputs/5/') ? server.live().map(copy) : [], sets: [SET] }];
    if (!who) return [401, { error: 'Sign in.' }];
    if (as !== String(who.user_id)) return [409, { reason: 'signed_in_as_another', error: 'Someone else signed in.' }];
    if (path.startsWith('/api/v1/inputs/')) {
      const made = [...server.annotations.values()].find(({ public_id }) => public_id === body.public_id);
      if (made) return [200, { ...copy(made), deleted_at: made.deleted ? 'now' : null }];
      const a = server.add(body.region.x, body.labels, who, body.public_id);
      server.writes.push({ method, id: a.id, who, body });
      return [201, copy(a)];
    }
    const a = server.annotations.get(Number(path.split('/')[4])), write = { method, id: a.id, who, body, was: copy(a) };
    const saved = fields => {
      server.writes.push(write);
      Object.assign(a, fields, { version: a.version + 1, updated_by: { id: who.user_id } });
      return [200, copy(a)];
    };
    const stale = [409, { reason: 'stale_version', annotation: copy(a) }];
    if (path.endsWith('/restore') && !a.deleted) return [409, { reason: 'not_deleted', annotation: copy(a) }];
    if (path.endsWith('/restore')) return a.version === (body.version ?? a.version) ? saved({ deleted: false }) : stale;
    if (a.deleted) return [409, method === 'DELETE' ? { reason: 'already_deleted', annotation: copy(a) } : { reason: 'deleted', error: 'This annotation was deleted: restore it first.' }];
    if (Number(method === 'DELETE' ? params.get('version') : body.version) !== a.version) return stale;
    if (method === 'DELETE') return saved({ deleted: true });
    const { region, labels = a.labels, description = a.description } = body;
    return saved({ region: { ...a.region, ...region }, labels, description });
  };
  const some_time = signal => new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, server.calm ? 1 : 1 + Math.floor(random() * (random() < 0.25 ? 400 : 40)));
    signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('aborted', 'AbortError')); });
  });
  const json = (data, status) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  server.fetch = async (url, { method = 'GET', body: text, signal, headers } = {}) => {
    const [path, query] = url.split('?'), params = new URLSearchParams(query), body = text ? JSON.parse(text) : undefined;
    if (!path.includes('annotations') && !path.includes('/user/me')) return json({}, 200);
    const who = server.session, name = [method, path.replace('/api/v1/', ''), text, params.get('version') && `v${params.get('version')}`].filter(Boolean).join(' ');
    if (method !== 'GET') server.story.push(`   -> ${name}, as ${who?.full_name ?? 'nobody'}`);
    await some_time(signal);
    const fate = server.calm || path.includes('/user/me') ? 1 : random();
    if (fate < 0.08) {
      server.story.push(`   x  ${name}: 502, not done`);
      return json({ error: 'Restarting.' }, 502);
    }
    if (refuses && method !== 'GET' && fate < 1 && fate > 0.85) {
      server.story.push(`   x  ${name}: 403`);
      return json({ error: 'No.' }, 403);
    }
    if (method !== 'GET' && fate > 0.16 && fate < 0.24) {
      server.story.push(`   x  ${name}: 504, done later`);
      setTimeout(() => server.story.push(`   *  ${name}, late: ${answer(method, path, params, body, who, headers['X-QABoard-Signed-In-As'])[0]}`), 1 + Math.floor(random() * max_late));
      return json({ error: 'Gateway timeout.' }, 504);
    }
    const [status, data] = answer(method, path, params, body, who, headers['X-QABoard-Signed-In-As']);
    server.story.push(`   *  ${name}: ${status} ${data.reason ?? ''}`);
    await some_time(signal);
    if (method !== 'GET' && fate < 0.16) {
      server.story.push(`   ?  ${name}: its answer is lost`);
      return json({ error: 'Gateway.' }, 502);
    }
    server.story.push(`   <- ${name}`);
    for (const a of data.version ? [data] : data.annotation ? [data.annotation] : []) server.known.set(a.id, Math.max(a.version, server.known.get(a.id) ?? 0));
    return json(data, status);
  };
  return server;
};

// the longest the server goes on with a request that a proxy gave up on
const max_late = 3000;

// In short, to compare: the screen, the server, and what people did
const look = list => list.map(a => `${a.x ?? a.region.x} ${a.labels.join('+')} ${a.description}`).sort().join(' | ');

const tell = async (seed, kind, steps) => {
  const random = numbers(seed), pick = list => list[Math.floor(random() * list.length)];
  const server = make_server(random, { refuses: kind === 'refused' });
  const problems = [], toasts = [], problem = (...words) => problems.push(words.join(' '));
  vi.mocked(toaster.show).mockImplementation(({ message }) => { toasts.push(String(message)); server.story.push(`   !  ${message}`); return 't'; });
  vi.stubGlobal('fetch', server.fetch);
  server.add(1, ['a']); server.add(2, ['b']); server.add(3, []);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(userQuery.queryKey, alice);
  const wrapper = ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const { result, unmount } = renderHook(() => useInputAnnotations('p', 5, { user: { id: 1 }, set_of: () => SET }), { wrapper });
  const pass = ms => act(() => vi.advanceTimersByTimeAsync(ms));
  await pass(20);
  server.calm = false;

  const shown = () => result.current.annotations, pending = pending_annotations(client, 'p', '1');
  // what should show, with only what Alice does: {id: {x, labels, description}}
  let wanted = new Map(shown().map(a => [a.id, { x: a.x, labels: a.labels, description: a.description }]));
  const done = [], undone = [];
  const did = change => {
    const before = structuredClone(wanted);
    change();
    done.push({ before, after: structuredClone(wanted) });
    undone.length = 0;
  };
  const key_of = id => [...wanted.keys()].find(key => pending.keyOf(key) === pending.keyOf(id));
  const give = (id, fields) => { if (wanted.has(key_of(id))) wanted.set(key_of(id), { ...wanted.get(key_of(id)), ...fields }); };
  const edit = (id, fields) => did(() => give(id, fields));
  // {what, value, seen, failed?}: `seen`, the annotation as it showed then
  const gestures = [];
  const gesture = (what, seen, value, go) => {
    const made = { what, seen, value, failed: null };
    gestures.push(made);
    server.story.push(`${what} ${seen.id} ${value ?? ''}`);
    act(() => { Promise.resolve(go()).then(saved => { made.failed = !saved; }, () => { made.failed = true; }); });
  };
  let next = 10;
  const on_one = task => { const a = pick(shown()); if (a) task(a); };
  const on_some = (share, task) => {
    const some = shown().filter(a => is_saved_id(a.id) && random() < share);
    if (some.length) task(some, some.map(annotation => ({ input: { id: 5 }, annotation })));
  };
  const box = (x, labels = []) => ({ group: 2, x, y: 0, ...size, labels });
  const refetch = () => { act(() => { client.refetchQueries({ queryKey: ['input-annotations'] }); }); };
  const actions = {
    draw: () => {
      const x = next++, seen = {};
      gesture('draw', seen, x, () => {
        const { id, saving } = result.current.create(box(x));
        seen.id = id;
        return saving;
      });
      did(() => wanted.set(seen.id, { x, labels: [], description: '' }));
    },
    paste: () => {
      const xs = [next++, next++];
      let ids;
      server.story.push(`paste ${xs}`);
      act(() => { ids = result.current.createMany(xs.map(x => box(x, ['p'])), 'Pasted'); });
      did(() => ids.forEach((id, i) => wanted.set(id, { x: xs[i], labels: ['p'], description: '' })));
    },
    move: () => on_one(a => { const x = next++; edit(a.id, { x }); gesture('move', a, x, () => result.current.update(a.id, { x, y: 0, w: 20, h: 20 })); }),
    label: () => on_one(a => { const label = `l${next++}`; edit(a.id, { labels: [label] }); gesture('label', a, label, () => result.current.update(a.id, { labels: [label] })); }),
    describe: () => on_one(a => { const description = `d${next++}`; edit(a.id, { description }); gesture('describe', a, description, () => result.current.update(a.id, { description })); }),
    remove: () => on_one(a => { did(() => wanted.delete(key_of(a.id))); gesture('delete', a, null, () => result.current.remove(a.id)); }),
    label_some: () => on_some(0.6, (some, picks) => {
      const label = `m${next++}`;
      did(() => some.forEach(a => give(a.id, { labels: [label] })));
      some.forEach(seen => gestures.push({ what: 'label some', seen, value: label }));
      server.story.push(`label ${some.map(a => a.id)} ${label}`);
      act(() => { result.current.relabelMany(picks, () => [label]); });
    }),
    remove_some: () => on_some(0.4, (some, picks) => {
      did(() => some.forEach(a => wanted.delete(key_of(a.id))));
      some.forEach(seen => gestures.push({ what: 'delete some', seen }));
      server.story.push(`delete ${some.map(a => a.id)}`);
      act(() => { result.current.removeMany(picks); });
    }),
    undo: () => {
      if (!result.current.can_undo) return;
      const entry = done.pop();
      if (entry) { undone.push(entry); wanted = structuredClone(entry.before); }
      gestures.forEach(made => { made.undone = true; });
      server.story.push('undo');
      act(() => { result.current.undoLast(); });
    },
    redo: () => {
      if (!result.current.can_redo) return;
      const entry = undone.pop();
      if (entry) { done.push(entry); wanted = structuredClone(entry.after); }
      server.story.push('redo');
      act(() => { result.current.redoLast(); });
    },
    refetch,
    try_now: () => act(() => try_now()),
  };
  const often = [...Object.keys(actions), 'move', 'label', 'undo', 'refetch'];

  // Bob changes what Alice just changed, more often than not. His values are easy to tell: x from 500, labels "bob…"
  const bob_changes = () => {
    const a = (random() < 0.6 && server.live().find(({ id }) => id === server.writes.at(-1)?.id)) || pick(server.live());
    if (!a) return;
    const what = pick(['move', 'label', 'delete']);
    if (what === 'move') a.region.x = 500 + next++;
    else if (what === 'label') a.labels = [`bob${next++}`];
    else a.deleted = true;
    Object.assign(a, { version: a.version + 1, updated_by: { id: 2 } });
    server.story.push(`Bob: ${what} ${a.id} => ${look([a])}, v${a.version}`);
    if (random() < 0.5) setTimeout(refetch, 1);
  };
  const is_bobs = value => typeof value === 'number' ? value >= 500 : value.startsWith('bob');

  const sign_in = async (who, { heard = true } = {}) => {
    server.session = who;
    server.story.push(`signed in: ${who?.full_name ?? 'nobody'}${heard ? '' : ", the app doesn't know"}`);
    if (heard) await act(async () => { setUser(client, who ?? logged_out_user); await vi.advanceTimersByTimeAsync(0); });
  };
  const someone_else_for_a_while = async () => {
    await pass(pick([0, 1, 15, 60]));
    const who = pick([bob, bob, null]), is_alices = () => client.getQueryData(userQuery.queryKey).user_id === alice.user_id;
    await sign_in(who, { heard: random() < 0.5 });
    // in another tab: Alice goes on in hers
    for (let i = pick([0, 1, 3]); i > 0 && is_alices(); i--) {
      actions[pick(often)]();
      await pass(pick([0, 1]));
    }
    await pass(pick([0, 15, 500, 5000]));
    if (who && !is_alices()) {
      server.calm = true;
      await pass(1000 + max_late);
      refetch();
      await pass(1000);
      server.calm = false;
      if (look(shown()) !== look(server.live())) problem('Bob sees', look(shown()), 'the server has', look(server.live()));
      if (result.current.can_undo || result.current.said) problem('Bob can undo what Alice did');
    }
    await sign_in(alice);
    await pass(100);
  };

  for (let i = 0; i < steps; i++) {
    // what came shows
    await pass(0);
    if (kind === 'sign in' && random() < 0.12) await someone_else_for_a_while();
    if (kind === 'others' && random() < 0.25) bob_changes();
    else actions[pick(often)]();
    for (const ms of [0, pick([0, 0, 1, 15, 60, 500])]) {
      if (ms) await pass(ms);
      // alone, people always see what they did
      if (kind === 'alone' && look(shown()) !== look([...wanted.values()])) problem(`step ${i}: shows`, look(shown()), 'they did', look([...wanted.values()]));
    }
  }

  server.story.push('the server answers again');
  server.calm = true;
  for (let i = 0; i < 4; i++) {
    act(() => try_now());
    await pass(40000);
  }
  refetch();
  await pass(50);
  if (result.current.saving) problem('still saving');
  if (look(shown()) !== look(server.live())) problem('shows', look(shown()), 'the server has', look(server.live()));
  const { added, changes } = pending.store.getState();
  if (Object.keys(added).length || Object.keys(changes).length) problem('left over:', JSON.stringify({ added, changes }));
  for (const { method, id, who } of server.writes) if (who !== alice) problem(method, id, 'was sent as', who.full_name);
  // (refused once it was done, by a try whose answer was lost: nobody can tell)
  if ((kind === 'alone' || kind === 'sign in') && look(server.live()) !== look([...wanted.values()])) problem('the server has', look(server.live()), 'they did', look([...wanted.values()]));
  const made = server.writes.filter(({ body, was }) => body?.region && !was).map(({ body }) => body.region.x);
  if (new Set(made).size !== made.length) problem('made twice:', made.join());

  // Nothing of Bob's went away but what Alice saw when she did it. Undoing isn't for what he did since
  for (const { method, id, who, body, was } of server.writes) {
    if (kind !== 'others' || who !== alice || !was || was.deleted) continue;
    const on_it = gestures.filter(({ seen }) => pending.keyOf(seen.id) === id);
    const seen_by = (what, field, value) => on_it.some(made => made.what.startsWith(what) && (field === 'x' ? made.seen.x : made.seen.labels?.join()) === value);
    if (method === 'DELETE') {
      if (is_bobs(was.region.x) && !seen_by('delete', 'x', was.region.x)) problem('deleted', id, 'that Bob moved to', was.region.x);
      if (is_bobs(was.labels.join()) && !seen_by('delete', 'labels', was.labels.join())) problem('deleted', id, 'that Bob labeled', was.labels);
    }
    if (body?.region && is_bobs(was.region.x) && body.region.x !== was.region.x && !on_it.some(({ value, seen }) => value === body.region.x && seen.x === was.region.x))
      problem('moved', id, 'to', body.region.x, 'over', was.region.x);
    if (body?.labels && is_bobs(was.labels.join()) && body.labels.join() !== was.labels.join() && !on_it.some(({ value, seen }) => value === body.labels.join() && seen.labels?.join() === was.labels.join()))
      problem('labeled', id, body.labels, 'over', was.labels);
  }
  // What couldn't be done was said
  const words = { draw: 'save the region', move: 'position', label: 'labels', describe: 'description', delete: 'delete' };
  for (const { what, seen, failed, undone: is_undone } of gestures) {
    if (!failed || is_undone) continue;
    const not_made = !is_saved_id(pending.keyOf(seen.id));
    // (nobody misses a region they deleted)
    if (not_made && gestures.some(other => other.what.startsWith('delete') && other.seen.id === seen.id)) continue;
    if (!toasts.some(text => text.includes(not_made ? words.draw : words[what]))) problem(what, seen.id, 'was lost without a word');
  }
  unmount();
  client.clear();
  vi.unstubAllGlobals();
  return { problems, story: server.story };
};

it.each(['alone', 'sign in', 'others', 'refused'])('%s: nothing is lost, nothing is done twice, nor as someone else', async kind => {
  vi.useFakeTimers();
  const failures = [];
  for (let seed = FROM; seed < FROM + SEEDS; seed++) if ((await tell(seed, kind, STEPS)).problems.length) failures.push(seed);
  let shortest = null;
  for (const seed of failures.slice(0, 20)) for (let steps = 1; steps <= (shortest?.steps ?? STEPS + 1) - 1; steps++) {
    const story = await tell(seed, kind, steps);
    if (story.problems.length) shortest = { seed, steps, ...story };
  }
  if (shortest) throw new Error(`${failures.length} of ${SEEDS} seeds: ${failures.join(', ')}. The shortest, ${shortest.seed}:\n${[...shortest.problems, '', ...shortest.story].join('\n')}`);
  expect(failures).toEqual([]);
}, 600000);
