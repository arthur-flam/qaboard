// What people did to annotations and the server hasn't said yet, laid over what it said last.
//
// TanStack Query's cache only has the server's answers. What's pending is here, by project, for all its inputs: it outlives the viewer
// (closed, then opened again), and an answer that left the server before a change can't undo it on the screen, nor bring back what
// was deleted. `annotations_with` puts both together; everything that shows annotations people edit reads it (useAnnotations.js).
//
// - A region made has a temporary id until the server gives one. `keyOf` knows both, for good: a viewer, an undo, a queue may still
//   have the first.
// - Changes to an annotation go to the server one after the other (`queue`), each from the version the server has: a quick move, then a
//   label, then an undo don't conflict with each other. What the server can't be told is sent again (keepTrying.js).
// - The functions here resolve what the server saved, or throw once what's shown is right again. Who calls them says it to people.
import { createStore } from "zustand";

import { userQuery } from "../api/queries";
import { person_id, usePersonStore } from "../hooks/person";
import { resetAfterEachTest } from "../testState";
import { keep_trying, NotTheirs, SignedOut, try_now } from "./keepTrying";
import {
  annotationGroupsQuery, answer_asked, asked_now, createAnnotation, deleteAnnotation, fetchInputAnnotations, from_annotation, inputAnnotationsKey, inputAnnotationsQuery,
  own_group, OWN_GROUP, REGION_FIELDS, restoreAnnotation, same_region, same_value, stale_annotation, temporary_id, type_of, updateAnnotation,
} from "./annotations";

const no_region = Object.fromEntries([...REGION_FIELDS, 'quote'].map(key => [key, null]));
const without = (object, key) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== String(key)));

export const add_group = (queryClient, project, group) => queryClient.setQueryData(annotationGroupsQuery(project).queryKey, current =>
  current && !current.groups.some(g => g.id === group.id) ? { ...current, groups: [...current.groups, group] } : current);

// Whether `a`, that the server has, is `fields` that `user` just made: `before`, the ids known then
const is_the_one = (a, { fields, user, before }) => (user?.id === undefined || a.created_by?.id === user.id) && (fields.group === OWN_GROUP || a.group === fields.group)
  && !before.has(a.id) && same_region(a, fields) && same_value(a.labels, fields.labels ?? []);

const nothing = {
  // {temporary id: the server's}
  ids: {},
  // {id: {input, annotation, made?, restoring?}}: made (`made`: see is_the_one), or brought back, and not saved yet
  added: {},
  // {id: [changes]}: not saved yet, the oldest first
  changes: {},
  // {id: {input, annotation, at}}: what the server answered to our changes. `at`: when (asked_now)
  saved: {},
  // {id: {at}}: deleted; `at` is null until the server did it
  deleted: {},
  // how many are on their way
  saving: 0,
};

// `data`: the server's answer for the input (inputAnnotationsQuery), undefined until it comes. `pending`: the store's state. `asked`: when
// that answer was asked (answer_asked)
export const annotations_with = (data, pending, input_id, asked) => {
  const here = entry => String(entry.input) === String(input_id);
  // asked before we knew, that answer doesn't count. A list asked later says if someone brought it back, or deleted it
  const since = at => at === null || !data || at > asked;
  const added = Object.entries(pending.added).filter(([, entry]) => here(entry));
  // the server has it, and we don't have its answer yet: once is enough
  const making = added.map(([, entry]) => entry.made).filter(made => made?.before);
  // nor of one brought back: a list asked before can have it as it was even before
  const listed = (data?.annotations ?? []).filter(a => !pending.added[a.id] && !making.some(made => is_the_one(a, made))).map(a => {
    const saved = pending.saved[a.id]?.annotation;
    return saved && saved.version > a.version ? saved : a;
  });
  const known = new Set(listed.map(a => String(a.id)));
  const more = [
    ...Object.entries(pending.saved).filter(([id, entry]) => here(entry) && !known.has(id) && !pending.added[id] && since(entry.at)),
    ...added,
  ].map(([, entry]) => entry.annotation);
  if (more.length === 0 && Object.keys(pending.deleted).length === 0 && Object.keys(pending.changes).length === 0) return listed;
  return [...listed, ...more]
    .filter(a => !pending.deleted[a.id] || !since(pending.deleted[a.id].at))
    .map(a => pending.changes[a.id] ? Object.assign({}, a, ...pending.changes[a.id]) : a);
};

const all = new WeakMap();
// `person`: whose changes they are (hooks/person.js): the next one to sign in has others, and doesn't see these
export const pending_annotations = (queryClient, project, person = '') => {
  const known = all.get(queryClient) ?? all.set(queryClient, new Map()).get(queryClient);
  const key = JSON.stringify([project, person]);
  if (!known.has(key)) known.set(key, make_pending(queryClient, project, person));
  return known.get(key);
};

// someone signed in: what waited for them is sent
const watched = new WeakSet();
const watch = queryClient => {
  if (watched.has(queryClient)) return;
  watched.add(queryClient);
  let before = person_id(queryClient.getQueryData(userQuery.queryKey));
  queryClient.getQueryCache().subscribe(({ type, query }) => {
    if (type !== 'updated' || query.queryKey[0] !== userQuery.queryKey[0]) return;
    const now = person_id(query.state.data);
    if (now !== undefined && now !== before) try_now();
    before = now;
  });
};

// Closing the page would lose what isn't sent, or answered: browsers ask. The stores that have some
const unsaved = new Set();
const ask_before_leaving = event => event.preventDefault();
const asks_before_leaving = () => unsaved.size > 0 ? window.addEventListener('beforeunload', ask_before_leaving) : window.removeEventListener('beforeunload', ask_before_leaving);
resetAfterEachTest(() => {
  unsaved.clear();
  asks_before_leaving();
});

const make_pending = (queryClient, project, person) => {
  watch(queryClient);
  const signed_in = () => queryClient.getQueryData(userQuery.queryKey);
  // Who makes a change, when it's made. `user`: who says so, if the app doesn't know
  const author = user => {
    const me = signed_in(), now = person_id(me) ?? person_id(user), id = person || (now === undefined ? '' : String(now));
    return { id, name: String(now) === id ? me?.full_name || me?.user_name || user?.full_name || user?.user_name : undefined };
  };
  // Throws when they aren't who is signed in: the server would take it for that one's. Once it said that nobody is, it's asked: maybe they signed
  // in again in another tab, or someone else did
  const is_sent_as = ({ id, name }) => async signed_out => {
    let me = signed_in();
    if (!id || (!me && !signed_out)) return;
    const is_them = () => !!me?.is_logged && String(person_id(me)) === id;
    if (signed_out || !me.is_logged) me = await queryClient.fetchQuery({ ...userQuery, staleTime: 0 });
    if (is_them()) return;
    // nobody: they may be about to sign in again, unless they signed out
    if (!me.is_logged && usePersonStore.getState().id === person) throw new SignedOut();
    throw new NotTheirs({ name, signed_in: me.is_logged });
  };
  const store = createStore(() => nothing);
  const get = store.getState;
  const set = change => store.setState(change);
  const keyOf = id => get().ids[id] ?? id;
  const answer = input_id => queryClient.getQueryData(inputAnnotationsKey(input_id, project));
  const annotations = input_id => annotations_with(answer(input_id), get(), input_id, answer_asked(answer(input_id)));
  const find = (input_id, id) => annotations(input_id).find(a => a.id === keyOf(id));
  // as the server has it: without what's pending
  const latest = (input_id, id) => {
    const listed = answer(input_id)?.annotations.find(a => a.id === id), saved = get().saved[id]?.annotation;
    return saved && !(listed?.version > saved.version) ? saved : listed;
  };
  // the list is still as old as the server's answer: who compares it with another list (the gallery) goes by its age
  // Not when someone else signed in since: the cache is theirs
  const is_signed_in = () => {
    const now = person_id(signed_in());
    return !person || now === undefined || String(now) === person;
  };
  const in_cache = (input_id, change) => is_signed_in() && queryClient.setQueryData(inputAnnotationsKey(input_id, project), data => data ? { ...data, annotations: change(data.annotations) } : data,
    { updatedAt: queryClient.getQueryState(inputAnnotationsKey(input_id, project))?.dataUpdatedAt });
  // What the server answered, unless we know a newer one: a list can come before an older answer. The cache has it too, for who reads it alone
  // (the runs' viewers)
  const keep = (input_id, annotation) => {
    const is_older = known => known?.version > annotation.version;
    in_cache(input_id, list => list.some(a => a.id === annotation.id) ? list.map(a => a.id === annotation.id && !is_older(a) ? annotation : a) : [...list, annotation]);
    if (!is_older(get().saved[annotation.id]?.annotation)) set(state => ({ saved: { ...state.saved, [annotation.id]: { input: input_id, annotation, at: asked_now() } } }));
  };
  // One they have at hand (ticked, in the gallery) of an input we didn't ask about, or asked before: shown as they have it until the server says
  const adopt = (input_id, annotation) => {
    const id = keyOf(annotation.id);
    // (an answer that's older than what they have: the gallery's list came after)
    const known = latest(input_id, id) ?? find(input_id, id);
    if (!get().deleted[id] && (known ? annotation.version > known.version : !answer(input_id)))
      set(state => ({ saved: { ...state.saved, [annotation.id]: { input: input_id, annotation, at: asked_now() } } }));
  };
  const reload = input_id => queryClient.invalidateQueries({ queryKey: inputAnnotationsKey(input_id, project) });

  const count = change => {
    set(state => ({ saving: state.saving + change }));
    if (get().saving > 0) unsaved.add(store);
    else unsaved.delete(store);
    asks_before_leaving();
  };

  // What's done to each annotation, one after the other: [{version, dropped}]. `version`: the one people saw when they did it. What we save moves those
  // that wait behind it; what someone else saved doesn't, even when a list brought it: the server refuses it, rather than write over what nobody saw
  const turns = new Map();
  // when those we deleted were, and their version since
  const erased = new Map();
  const queues = new Map();
  const queue = (input_id, id, task) => {
    const waiting = turns.get(keyOf(id)) ?? [];
    // (what waits hides what a list says)
    const version = waiting.at(-1)?.version ?? Math.max(latest(input_id, keyOf(id))?.version ?? 0, erased.get(keyOf(id))?.version ?? 0);
    const turn = { version, dropped: false };
    turns.set(keyOf(id), [...waiting, turn]);
    count(1);
    const next = (queues.get(keyOf(id)) ?? Promise.resolve()).catch(() => {}).then(() => task(turn)).finally(() => {
      turns.set(keyOf(id), turns.get(keyOf(id)).filter(other => other !== turn));
      count(-1);
    });
    queues.set(keyOf(id), next);
    return next;
  };
  // (more than one: someone else changed it too)
  const moved_on = (id, { version }, saved) => {
    if (saved === version + 1 || version === 0) turns.get(id)?.forEach(turn => { if (turn.version === version) turn.version = saved; });
  };
  // Theirs wins: ours, and what waited behind it, were made on what they changed. {changes, deletes}: what that was, to say it
  const drop = id => {
    const { changes, deleted, added } = get(), deletes = deleted[id]?.at === null;
    turns.get(id)?.forEach(turn => { turn.dropped = true; });
    set({ changes: without(changes, id), deleted: deletes ? without(deleted, id) : deleted, added: without(added, id) });
    return { changes: Object.assign({}, ...(changes[id] ?? [])), deletes };
  };
  // A few requests at a time: hundreds of regions change together. Not while one waits for another try
  let sending = 0;
  const places = [];
  const send = (task, by) => keep_trying(async again => {
    const waits = sending >= 6;
    if (waits) await new Promise(resolve => places.push(resolve));
    else sending++;
    try {
      // someone else may have signed in meanwhile
      if (waits) await is_sent_as(by)(false);
      return await task(again);
    } finally {
      if (places.length > 0) places.shift()();
      else sending--;
    }
  }, is_sent_as(by));
  // regions being made: temporary id => the promise of the saved one
  const making = new Map();
  const id_saved = async id => making.has(id) ? (await making.get(id)).id : keyOf(id);

  // ids that the regions made here got
  const claimed = new Set();
  // The one that a try made although we didn't get its answer
  const made_already = async (input_id, made) => {
    const found = (await fetchInputAnnotations(input_id, project)).annotations.find(a => !claimed.has(a.id) && is_the_one(a, made)) ?? null;
    if (found) claimed.add(found.id);
    return found;
  };

  // `fields`: {group, type?, the region's (REGION_FIELDS), image_width, image_height, labels?, description?, color?}, without what it doesn't have.
  // `user`: who makes it. {id, saving}: its temporary id, and the promise of {saved, made?}, `made` being the set the server made for it
  const make = (input_id, fields, { user, own_set_name } = {}) => {
    const id = temporary_id(), by = author(user);
    const now = new Date().toISOString();
    const ids_of = data => data ? new Set(data.annotations.map(a => a.id)) : null;
    const making_it = { fields, user, before: ids_of(answer(input_id)) };
    set(state => ({ added: { ...state.added, [id]: { input: input_id, made: making_it, annotation: {
      id, input: input_id, ...no_region, labels: [], description: '', color: null, method: 'manual', created_by: user, created_at: now, updated_by: user,
      updated_at: now, version: 0, can_edit: true, saving: true, ...fields, type: type_of(fields),
    } } } }));
    const saving = queue(input_id, id, async turn => {
      try {
        const saved = await send(async again => {
          making_it.before ??= ids_of(await queryClient.ensureQueryData(inputAnnotationsQuery(input_id, project)));
          const found = again && await made_already(input_id, making_it);
          if (found) return found;
          // someone else may have signed in while we asked
          await is_sent_as(by)(false);
          return createAnnotation(input_id, fields, project);
        }, by);
        claimed.add(saved.id);
        // the server made the user's own set: what's being made after this goes there too
        const groups = queryClient.getQueryData(annotationGroupsQuery(project).queryKey)?.groups;
        const made = fields.group === OWN_GROUP && !groups?.some(g => g.id === saved.group) ? { ...own_group(own_set_name, user), id: saved.group, public_id: saved.set_public_id } : null;
        if (made && is_signed_in()) add_group(queryClient, project, made);
        // what people did to it meanwhile is waiting in the queue of its temporary id
        queues.set(saved.id, queues.get(id));
        turns.set(saved.id, turns.get(id));
        moved_on(saved.id, turn, saved.version);
        in_cache(input_id, list => list.some(a => a.id === saved.id) ? list : [...list, saved]);
        set(state => {
          const { [id]: added, ...others } = state.added;
          const moved = object => object[id] ? { ...without(object, id), [saved.id]: object[id] } : object;
          return {
            ids: { ...state.ids, [id]: saved.id },
            added: {
              ...(fields.group === OWN_GROUP ? Object.fromEntries(Object.entries(others).map(([key, entry]) => [key, entry.annotation.group === OWN_GROUP ? { ...entry, annotation: { ...entry.annotation, group: saved.group } } : entry])) : others),
              // undone, then done again meanwhile: it shows until that's saved
              ...(added?.restoring ? { [saved.id]: { ...added, annotation: { ...added.annotation, id: saved.id, group: saved.group } } } : {}),
            },
            changes: moved(state.changes),
            deleted: moved(state.deleted),
            saved: { ...state.saved, [saved.id]: { input: input_id, annotation: saved, at: asked_now() } },
          };
        });
        return { saved, made };
      } catch (error) {
        // what it had become, to save elsewhere. null: deleted meanwhile
        error.wanted = get().deleted[id] ? null : Object.assign({}, fields, ...(get().changes[id] ?? []));
        set(state => ({ added: without(state.added, id), changes: without(state.changes, id), deleted: without(state.deleted, id) }));
        throw error;
      }
    });
    making.set(id, saving.then(({ saved }) => saved));
    // who doesn't wait for it doesn't get an unhandled rejection
    making.get(id).catch(() => {});
    saving.catch(() => {});
    return { id, saving };
  };

  // `changes`: some of REGION_FIELDS, {labels, description, color}. Shown at once. Resolves what's saved, or null when there was
  // nothing to save: it couldn't be made, or a conflict before it dropped this one too.
  // An error that says what else it stopped has it in `dropped` (drop)
  const change = (input_id, given_id, fields) => {
    const id = keyOf(given_id), by = author();
    // another object each time: undone then done again, the same fields wait twice
    const changes = { ...fields };
    set(state => ({ changes: { ...state.changes, [id]: [...(state.changes[id] ?? []), changes] } }));
    const done = () => set(state => {
      const left = (state.changes[keyOf(id)] ?? []).filter(c => c !== changes);
      return { changes: left.length ? { ...state.changes, [keyOf(id)]: left } : without(state.changes, keyOf(id)) };
    });
    return queue(input_id, id, async turn => {
      const real = await id_saved(id).catch(() => null);
      if (real === null || turn.dropped) return null;
      try {
        const saved = await send(() => updateAnnotation(real, turn.version, changes, project), by).catch(error => {
          // it's what we wanted already: our own change, whose answer got lost
          const current = stale_annotation(error);
          if (current && Object.keys(changes).every(key => same_value(current[key], changes[key]))) return current;
          throw error;
        });
        moved_on(real, turn, saved.version);
        keep(input_id, saved);
        done();
        return saved;
      } catch (error) {
        const current = stale_annotation(error);
        if (current) keep(input_id, current);
        else reload(input_id);
        if (current !== undefined || error?.response?.data?.reason === 'deleted') error.dropped = drop(real);
        else done();
        throw error;
      }
    });
  };

  // Hidden at once. Resolves its id, null when it couldn't be made, or someone else changed it before
  const erase = (input_id, given_id) => {
    const id = keyOf(given_id), by = author();
    // brought back meanwhile, it isn't ours to hide
    const mine = { at: null };
    set(state => ({ deleted: { ...state.deleted, [id]: mine } }));
    return queue(input_id, id, async turn => {
      const real = await id_saved(id).catch(() => null);
      if (real === null || turn.dropped) return null;
      try {
        await send(() => deleteAnnotation(real, turn.version, project), by).catch(already('already_deleted'));
      } catch (error) {
        const current = stale_annotation(error);
        if (current) keep(input_id, current);
        else reload(input_id);
        // (`deletes`: another time than this one, undone then done again)
        const again = get().deleted[real] !== mine;
        if (current !== undefined) {
          const dropped = drop(real);
          error.dropped = { ...dropped, deletes: dropped.deletes && again };
        }
        else set(state => state.deleted[real] === mine ? { deleted: without(state.deleted, real) } : {});
        throw error;
      }
      const at = asked_now(), version = turn.version + 1;
      erased.set(real, { at, version });
      moved_on(real, turn, version);
      set(state => ({ saved: without(state.saved, real), ...(state.deleted[real] === mine ? { deleted: { ...state.deleted, [real]: { at } } } : {}) }));
      in_cache(input_id, list => list.filter(a => a.id !== real));
      return real;
    });
  };

  // Shows at once, as it was (`annotation`). null: it's there, as it couldn't be deleted
  const bring_back = (input_id, annotation) => {
    const id = keyOf(annotation.id), by = author();
    if (find(input_id, id)) return Promise.resolve(null);
    const token = {};
    const mine = { input: input_id, annotation: { ...annotation, id }, restoring: token };
    // (`made`: not saved yet, the server's list can have it already)
    set(state => ({ deleted: without(state.deleted, id), added: { ...state.added, [id]: { ...mine, made: state.added[id]?.made } } }));
    const settle = more => set(state => {
      const entry = state.added[keyOf(id)];
      return { ...(entry?.restoring === token ? { added: without(state.added, keyOf(id)) } : {}), ...more?.(state) };
    });
    return queue(input_id, id, async turn => {
      const real = await id_saved(id).catch(() => null);
      if (real === null || turn.dropped) return settle() ?? null;
      try {
        const restored = await send(() => restoreAnnotation(real, project), by).catch(already('not_deleted'));
        if (restored) {
          moved_on(real, turn, restored.version);
          keep(input_id, restored);
        }
        // it's there, but we don't know its version
        else await queryClient.refetchQueries({ queryKey: inputAnnotationsKey(input_id, project) });
        erased.delete(real);
        settle();
        return restored ?? { ...annotation, id: real };
      } catch (error) {
        // (it's still there when it couldn't be deleted either)
        settle(state => erased.has(real) ? { deleted: { ...state.deleted, [real]: { at: erased.get(real).at } } } : {});
        throw error;
      }
    });
  };

  return { store, keyOf, find, is_signed_in, annotations, is_deleted: id => !!get().deleted[keyOf(id)], adopt, make, change, erase, bring_back };
};

// A 409 that says it's done: by a try whose answer got lost, or by someone else
const already = reason => error => {
  const data = error?.response?.data;
  if (data?.reason !== reason) throw error;
  return data.annotation ? from_annotation(data.annotation) : null;
};
