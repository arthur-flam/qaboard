// An input's annotations, and what people do to them: said, undone, done again.
// - What they do shows at once and is sent, one change after the other for each annotation: pendingAnnotations.js
// - 409 stale_version: someone changed it meanwhile. We show theirs, drop ours, and say what wasn't saved
// - the server doesn't answer: what people did stays, and is sent until it's saved (keepTrying.js)
// - what people did is undone with Undo, or Ctrl+Z from the last one: a region drawn is deleted, a deleted one restored, a change put
//   back; and done again with Ctrl+Shift+Z. It's another change for the server: the history has both
// - what was done is said quietly, in the viewer (`said`: a line with Undo): hundreds of regions make hundreds of messages. Toasts
//   are for errors, conflicts, and what people change in someone else's set or on several images
import { createElement, Fragment, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import { Intent } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { usePerson } from "../hooks/person";
import { toaster } from "../toaster";
import { track } from "../telemetry/analytics";
import { plural_number } from "../utils/plural";
import {
  annotationGroupQuery, annotationGroupsQuery, answer_asked, inputAnnotationsQuery, createAnnotationGroup, updateAnnotationGroup, same_value, stale_annotation, person, annotation_label, change_done, disagreements_of,
  is_narrower, is_whole, other_annotators, whose_set, REGION_FIELDS,
} from "./annotations";
import { add_group, annotations_with, pending_annotations } from "./pendingAnnotations";

// What changes were, for messages: ["the new position", "the labels"]
const changed_parts = changes => {
  const parts = [];
  if (REGION_FIELDS.some(key => key in changes)) parts.push('the new position');
  if ('labels' in changes) parts.push('the labels');
  if ('description' in changes) parts.push('the description');
  if ('color' in changes) parts.push('the color');
  return parts.length ? parts : ['your change'];
};
const describe_changes = changes => changed_parts(changes).join(' and ');
// of a conflict: all that it stopped
const not_saved = ({ changes, deletes }) => {
  if (Object.keys(changes).length === 0 && deletes) return "it isn't deleted";
  const parts = changed_parts(changes), many = parts.length > 1 || 'labels' in changes;
  return `${parts.join(' and ')} ${many ? "weren't" : "wasn't"} saved${deletes ? ", and it isn't deleted" : ''}`;
};

// Whether someone else changed `annotation` since it was `as`, some of its fields, as `user` left it: undoing would write over theirs
const WRITTEN = [...REGION_FIELDS, 'labels', 'description', 'color'];
const changed_since = (annotation, as, user) => user?.id !== undefined && annotation?.updated_by?.id !== undefined && annotation.updated_by.id !== user.id
  && WRITTEN.some(key => key in as && !same_value(annotation[key], as[key]));

// "The whole input: +good"
const whole_done = (sign, annotation) => `The whole input: ${annotation.labels?.length ? annotation.labels.map(label => `${sign}${label}`).join(' ') : `${sign}description`}`;

// One at a time: the last thing people did
const undo_toast = 'annotation-undo';

// The Inputs page's filters by set and label, and its tiles' counts: asked again once people are back on it (InputsPage.jsx), not
// for every box they draw. A collection's page asks once its viewer is closed (CollectionPage.jsx)
const refresh_inputs = (queryClient, { counts = false } = {}) => queryClient.invalidateQueries({
  predicate: ({ queryKey }) => (queryKey[0] === 'inputs' && (counts || queryKey[2] === 'facets')) || ['collection-inputs', 'collection-summary'].includes(queryKey[0]), refetchType: 'none',
});

// The sets of the project, and what users can do: {groups, can_create, own_set_name}
// `options`: annotationGroupsQuery's. The sets listed stay while others are asked for
export const useAnnotationGroups = (project, options) => {
  const queryClient = useQueryClient();
  const query = useQuery({ ...annotationGroupsQuery(project, options), placeholderData: (previous, last) => last?.queryKey[1] === project ? previous : undefined });
  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['annotation-sets'] });
    queryClient.invalidateQueries({ queryKey: ['input-annotations'] });
    // the run viewers' QA-Board annotations, and whether they ask for them (regionProviders.js)
    queryClient.invalidateQueries({ queryKey: ['image-regions', 'annotations-qaboard'] });
    queryClient.invalidateQueries({ queryKey: ['annotated-inputs'] });
    refresh_inputs(queryClient);
  };
  // a set the project doesn't list yet, e.g. found by its name: listed until the page is loaded again
  const add = group => add_group(queryClient, project, group);
  // errors, e.g. a name that is taken, are thrown: who asked says them where users look
  const create = async fields => {
    const group = await createAnnotationGroup({ project, ...fields });
    track('annotation_set_create', { visibility: group?.visibility }, { project_id: project });
    add(group);
    refresh();
    return group;
  };
  const update = async (group, fields) => {
    const saved = await updateAnnotationGroup(group.id, fields, project);
    refresh();
    return saved;
  };
  // The set with its `annotators`, when these fields would hide it from others who annotated in it, else null: people are told first (NarrowAlert)
  const hides_from_others = async (group, fields) => {
    if (!fields.visibility || !is_narrower(fields.visibility, group)) return null;
    const known = await queryClient.fetchQuery(annotationGroupQuery(group.id, project));
    return other_annotators(known).length > 0 ? known : null;
  };
  return {
    groups: query.data?.groups ?? [],
    can_create: query.data?.can_create,
    own_set_name: query.data?.own_set_name,
    isPending: query.isPending && !!project,
    error: query.error,
    create,
    update,
    add,
    hides_from_others,
    refetch: query.refetch,
  };
};


// Who's signed in (useUser's), as annotations' authors are: useInputAnnotations' `user`. null for nobody. The same object while they're the same
// person, for what's computed from it
export const useMe = user => {
  const { is_logged, user_id, user_public_id, user_name, full_name } = user ?? {};
  return useMemo(() => is_logged ? { id: user_id, public_id: user_public_id, user_name, full_name } : null, [is_logged, user_id, user_public_id, user_name, full_name]);
};

// What people did in the viewer, the last one last: {input_id, undo(), redo()}, or `inputs`, their ids, when it's on several. Each is done or undone, once at a time: the message's
// Undo and Ctrl+Z don't undo it twice. Doing something new forgets what was undone, on the same input. `whose`: each person has theirs
export const useUndos = (whose = '') => {
  const done = useRef([]);
  const undone = useRef([]);
  // both, for the buttons
  const [left, setLeft] = useState({ done: [], undone: [] });
  const changed = () => setLeft({ done: [...done.current], undone: [...undone.current] });
  const here = (entry, input_id) => entry.whose === whose && (entry.input_id === undefined || String(entry.input_id) === String(input_id));
  const without = (list, entry) => list.filter(e => e !== entry);
  const remember = entry => {
    entry.whose = whose;
    done.current.push(entry);
    undone.current = undone.current.filter(e => !(entry.inputs ?? [entry.input_id]).some(id => here(e, id)));
    changed();
    return entry;
  };
  const forget = entry => {
    done.current = without(done.current, entry);
    undone.current = without(undone.current, entry);
    changed();
  };
  const undo = entry => {
    if (!entry || !done.current.includes(entry)) return Promise.resolve(null);
    done.current = without(done.current, entry);
    if (entry.redo) undone.current.push(entry);
    changed();
    return entry.undo();
  };
  const redo = entry => {
    if (!entry || !undone.current.includes(entry)) return Promise.resolve(null);
    undone.current = without(undone.current, entry);
    done.current.push(entry);
    changed();
    return entry.redo();
  };
  // Several made together (`make()`, that remembers each), undone together
  const together = (input_id, make) => {
    const before = done.current;
    done.current = [];
    make();
    const made = done.current;
    done.current = before;
    if (made.length === 0) return null;
    return remember({
      input_id,
      undo: () => Promise.all(made.toReversed().map(entry => entry.undo())),
      redo: () => Promise.all(made.map(entry => entry.redo())),
    });
  };
  // Ctrl+Z: what was done on the image shown, not on another that people don't see
  const last = input_id => done.current.findLast(e => here(e, input_id));
  const last_undone = input_id => undone.current.findLast(e => here(e, input_id));
  const undoLast = input_id => undo(last(input_id));
  const redoLast = input_id => redo(last_undone(input_id));
  const can_undo = input_id => left.done.some(entry => here(entry, input_id));
  const can_redo = input_id => left.undone.some(entry => here(entry, input_id));
  const is_done = entry => done.current.includes(entry);
  // The server refused `changes` of an annotation (`is_it(id)`), made over `previous`: what was done to it after puts back what was there before
  const refused = (is_it, changes, previous) => {
    for (const entry of done.current) {
      if (!entry.previous || !is_it(entry.annotation)) continue;
      for (const key of Object.keys(changes)) if (key in entry.previous && same_value(entry.previous[key], changes[key])) entry.previous[key] = previous[key];
    }
  };
  return { remember, forget, undo, redo, refused, together, is_done, last, last_undone, undoLast, redoLast, can_undo, can_redo };
};


// `onSaved(temporary_id, saved, made)`: an annotation drawn was saved, with its id. `made`: the set the server made for it, if any.
// `user`: who draws, shown until it's saved. `own_set_name`: the set it makes.
// `onMany`: several were changed at once, or put back.
// `set_of(annotation)`: its set, to say whose it is. `next_set(sets)`: among those, the one to draw into when a region was refused.
export const useInputAnnotations = (project, input_id, { user, own_set_name, onSaved, onMany, set_of, next_set } = {}) => {
  const queryClient = useQueryClient();
  const whose = usePerson();
  const undos = useUndos(whose);
  const undo_action = entry => ({ text: 'Undo', icon: 'undo', onClick: () => undos.undo(entry) });
  // The last thing done on each input, in words: {whose, message, undo()?, action?: {text, title, onClick}, what else they may have meant}.
  // By input: what was done on the one before can be saved once the next one shows
  const [said, setAllSaid] = useState({});
  const setSaid = next => setAllSaid(all => ({ ...all, [input_id]: typeof next === 'function' ? next(all[input_id] ?? null) : next }));
  // `shown`: the message with a link
  const said_undo = (message, entry, icon = 'edit', shown = message) => {
    entry.words = message;
    // not what was done before it
    setSaid(null);
    return toaster.show({ message: shown, intent: Intent.NONE, icon, timeout: 10000, action: undo_action(entry) }, undo_toast);
  };
  // `saved`: whether it's about a change, that the server has
  const say = (message, entry, { saved = !!entry, action = null } = {}) => {
    if (entry) entry.words = message;
    const words = { whose, message, saved, action, undo: entry ? () => over(undos.undo, entry, 'Undone') : null };
    setSaid(words);
    return words;
  };
  // Said once saved, unless people did something else since: that's what is said then
  const say_done = (message, entry) => {
    entry.words = message;
    if (undos.last(input_id) === entry) say(message, entry);
  };
  // of one: in the viewer, else (a gallery) in a message
  const say_it = (message, entry, icon) => input_id === undefined ? said_undo(message, entry, icon) : say_done(message, entry);
  // "Undone: labeled car", at once. Not anymore when it couldn't be: the region is gone, the server refused
  const over = async (act, entry, verb) => {
    if (!entry) return null;
    const words = say(entry.words ? `${verb}: ${entry.words[0].toLowerCase()}${entry.words.slice(1)}` : verb, undefined, { saved: true });
    const answer = await act(entry);
    if (Array.isArray(answer) ? !answer.some(Boolean) : !answer) setSaid(current => current === words ? null : current);
    return answer;
  };
  const query = useQuery(inputAnnotationsQuery(input_id, project));
  const pending = pending_annotations(queryClient, project, whose);
  const state = useStore(pending.store);
  const asked = answer_asked(query.data, query.dataUpdatedAt);
  const annotations = useMemo(() => annotations_with(query.data, state, input_id, asked), [query.data, state, input_id, asked]);
  const find = id => pending.find(input_id, id);
  // what undoes the drawing of a region, by its temporary id, and the server's
  const drawings = useRef(new Map());
  const warn = (message, { intent = Intent.DANGER, icon = 'error', timeout = 8000 } = {}) => toaster.show({ message, intent, icon, timeout });
  // the counts of the Inputs page's thumbnails
  const recount = () => {
    // like the server: those of the set filtered by, else of the sets that aren't archived
    const { groups = [] } = queryClient.getQueryData(inputAnnotationsQuery(input_id, project).queryKey) ?? {};
    const now = pending.annotations(input_id);
    const archived = new Set(groups.filter(group => group.archived).map(group => group.id));
    for (const [queryKey, pages] of queryClient.getQueriesData({ queryKey: ['inputs'] })) {
      // (someone else signed in since: they don't see all of these)
      if (!pages?.pages || !pending.is_signed_in()) continue;
      const only = queryKey[2]?.annotation_set;
      const counted = now.filter(a => only ? only === a.set_public_id || only === String(a.group) : !archived.has(a.group));
      const count = counted.length, whole_labels = [...new Set(counted.filter(is_whole).flatMap(a => a.labels))], disagreements = disagreements_of(counted);
      queryClient.setQueryData(queryKey, {
        ...pages, pages: pages.pages.map(page => page?.inputs ? { ...page, inputs: page.inputs.map(i => String(i.id) === String(input_id) ? { ...i, annotations: count, whole_labels, disagreements } : i) } : page),
      });
    }
    queryClient.invalidateQueries({ queryKey: ['annotation-sets'] });
    // the run viewers' QA-Board annotations (regionProviders.js)
    queryClient.invalidateQueries({ queryKey: ['image-regions', 'annotations-qaboard'] });
    queryClient.invalidateQueries({ queryKey: ['annotated-inputs'] });
    // collections with regions of these annotations say that they changed
    queryClient.invalidateQueries({ queryKey: ['collection-changed-regions'] });
    refresh_inputs(queryClient);
  };

  // The server's answer says that what we know of the sets, or of what people can do, is old
  const ask_again = error => {
    if (![403, 404, 409].includes(error?.response?.status)) return Promise.resolve();
    queryClient.invalidateQueries({ queryKey: ['input-annotations'] });
    return queryClient.invalidateQueries({ queryKey: ['annotation-sets'] });
  };
  // Regions that the server refused, e.g. their set was archived meanwhile: kept in the message, to save in a set that people can draw into
  const refused = useRef([]);
  const say_refused = async (error, fields) => {
    const { groups = [] } = queryClient.getQueryData(annotationGroupsQuery(project).queryKey) ?? {};
    const where = groups.find(group => group.id === fields.group)?.name;
    refused.current.push({ fields, save: create });
    await ask_again(error).catch(() => {});
    const count = refused.current.length;
    if (count === 0) return;
    const next = [403, 404, 409].includes(error?.response?.status) ? next_set?.(queryClient.getQueryData(annotationGroupsQuery(project).queryKey)?.groups ?? []) : null;
    toaster.show({
      message: `Could not save ${count === 1 ? 'the region' : plural_number(count, 'region')}${where && !errorMessage(error).includes(where) ? ` in ${where}` : ''}: ${errorMessage(error)}`, intent: Intent.DANGER, icon: 'error',
      // it's the only place that has them
      timeout: next ? 0 : 8000, onDismiss: () => { refused.current = []; },
      action: next ? { text: `Save in ${next.name}`, icon: 'floppy-disk', onClick: () => {
        const again = refused.current;
        refused.current = [];
        for (const { fields: region, save } of again) save({ ...region, group: next.id });
      } } : undefined,
    }, 'annotation-refused');
  };

  // A region drawn, or copied: `fields`, like pendingAnnotations.js' make. {id, saving}: `saving` resolves the saved annotation.
  // `quiet`: one of several, that are said together. `hint`: said after it's added
  const create = (fields, { quiet = false, hint = '' } = {}) => {
    const { id, saving } = pending.make(input_id, fields, { user, own_set_name });
    let was = null;
    const drawn = undos.remember({
      input_id,
      undo: () => {
        const now = find(id);
        if (changed_since(now, as_drawn(), user)) return leave(now);
        was = now ?? was;
        return remove(id, { undoes: true });
      },
      redo: () => was ? restore(was) : Promise.resolve(null),
    });
    // with the label it was given next (`finishes`), and without what someone else may say of it
    const as_drawn = () => ({ description: '', color: null, ...fields, ...drawn.finished });
    drawings.current.set(id, drawn);
    const saved_one = saving.then(({ saved, made }) => {
      drawings.current.set(saved.id, drawn);
      if (pending.is_signed_in()) onSaved?.(id, saved, made);
      // (someone deleted it before we had the server's answer)
      if (saved.deleted_at) undos.forget(drawn);
      // who sees their set: the panel always says it, next to "Save in"
      else if (!quiet) say_done(`${is_whole(fields) ? whole_done('+', fields) : `Added ${annotation_label(fields) || 'a region'}`}${made ? ` to your own set, ${made.name}` : ''}${hint}`, drawn);
      track('annotation_create', { method: fields.method ?? 'manual', labels: fields.labels?.length ?? 0 }, { project_id: project });
      recount();
      return saved;
    }, error => {
      undos.forget(drawn);
      if (error.wanted) say_refused(error, error.wanted);
      throw error;
    });
    // the toast says it: callers who don't wait for it don't get an unhandled rejection
    saved_one.catch(() => {});
    return { id, saving: saved_one };
  };

  // Not undone, nor done again: someone else changed it since
  const leave = annotation => {
    warn(`${person(annotation.updated_by) ?? 'Someone'} changed this region since: it's left as it is.`, { intent: Intent.WARNING, icon: 'undo' });
    return Promise.resolve(null);
  };
  // changes: some of {x, y, w, h, start, end, labels, description, color}. Resolves what's saved, else null
  // `undoes`: they put back what was there. `finishes`: the first label of a region just drawn is part of drawing it: one thing to undo
  const update = async (id, changes, { undoes = false, finishes = false } = {}) => {
    const before = find(id);
    if (!before) return null;
    const changed = Object.keys(changes).some(key => !same_value(before[key], changes[key]));
    const previous = Object.fromEntries(Object.keys(changes).map(key => [key, before[key]]));
    // `as`: as we left it
    const put_back = (fields, as) => changed_since(find(id), as, user) ? leave(find(id)) : update(id, fields, { undoes: true });
    const drawn = finishes ? drawings.current.get(id) ?? drawings.current.get(before.id) : null;
    const entry = drawn && undos.last(input_id) === drawn ? drawn : changed && !undoes ? undos.remember({
      input_id, annotation: before.id, previous, undo: () => put_back(previous, changes), redo: () => put_back(changes, previous),
    }) : null;
    if (entry && entry === drawn) entry.finished = changes;
    // the region is still drawn, without its label
    const forget = () => { if (entry && entry !== drawn) undos.forget(entry); };
    let saved;
    try {
      saved = await pending.change(input_id, id, changes);
    } catch (error) {
      forget();
      const current = stale_annotation(error);
      if (current === undefined) {
        undos.refused(other => pending.keyOf(other) === pending.keyOf(before.id), changes, previous);
        warn(`Could not save ${describe_changes(error.dropped?.changes ?? changes)}: ${errorMessage(error)}`);
        ask_again(error);
      }
      else {
        const by = person(current?.updated_by);
        warn(`${by ? `${by} changed` : 'Someone changed'} this region meanwhile: it's reloaded, ${not_saved(error.dropped)}. Make your change again on theirs.`, { intent: Intent.WARNING, icon: 'refresh', timeout: 10000 });
      }
      return null;
    }
    if (!saved) {
      forget();
      return null;
    }
    queryClient.invalidateQueries({ queryKey: ['image-regions', 'annotations-qaboard'] });
    queryClient.invalidateQueries({ queryKey: ['collection-changed-regions'] });
    // the tiles have the labels of whole inputs
    if ('labels' in changes && is_whole(before)) recount();
    else if ('labels' in changes) refresh_inputs(queryClient);
    // moved, resized, relabeled: said, as it's easy to do by mistake. In someone else's set, with whose it is
    const group = set_of?.(before);
    const words = entry && (entry === drawn ? `Added ${annotation_label({ ...before, ...changes }) || 'a region'}` : change_done(before, { ...before, ...changes }, group));
    if (words) say_it(words, entry);
    return saved;
  };

  const restore = async annotation => {
    try {
      const restored = await pending.bring_back(input_id, annotation);
      if (restored) recount();
      return restored;
    } catch (error) {
      warn(`Could not restore the annotation: ${errorMessage(error)}`);
      return null;
    }
  };

  // Hidden at once. The message offers to undo it. `undoes`: a drawing that Ctrl+Z undoes: the next Ctrl+Z goes on with what
  // was done before it, it doesn't bring it back. Resolves its id, else null
  const remove = async (id, { undoes = false } = {}) => {
    const before = find(id);
    if (!before) return null;
    const entry = { input_id, undo: () => restore(before), redo: () => changed_since(find(id), before, user) ? leave(find(id)) : remove(id, { undoes: true }) };
    if (!undoes) undos.remember(entry);
    let gone;
    try {
      gone = await pending.erase(input_id, id);
    } catch (error) {
      undos.forget(entry);
      if (stale_annotation(error) === undefined) warn(`Could not delete the annotation: ${errorMessage(error)}`);
      else warn(`Someone changed this region meanwhile: it's reloaded, and wasn't deleted${Object.keys(error.dropped.changes).length ? `; ${not_saved(error.dropped)}` : ''}. Delete it again if you still want to.`, { intent: Intent.WARNING, icon: 'refresh', timeout: 10000 });
      return null;
    }
    // it couldn't be made: there's nothing to bring back
    if (gone === null) {
      undos.forget(entry);
      return null;
    }
    recount();
    track('annotation_delete', {}, { project_id: project });
    if (undoes) return gone;
    const group = set_of?.(before);
    const words = is_whole(before) ? whole_done('−', before) : `Deleted ${annotation_label(before) || 'the region'}`;
    if (group && !group.mine) say_it(`${words}, in ${whose_set(group)}`, entry, 'trash');
    else say_done(words, entry);
    return gone;
  };

  // (a whole input is no region)
  const noun_of = picks => picks.some(({ annotation }) => is_whole(annotation)) ? 'annotation' : 'region';
  // -- Several at once, on any image: those ticked (picked.js), [{input, annotation}]. One message, that undoes them all.

  // `task(pick)` for each: all show at once. What each answered, but the failures
  const for_each = async (picks, task) => {
    const answers = await Promise.allSettled(picks.map(task));
    const failures = answers.filter(({ status, value }) => status === 'rejected' || !value);
    // all that conflicts stopped: also what people did to them one by one
    const dropped = failures.map(({ reason }) => reason?.dropped).filter(Boolean);
    const stopped = { changes: Object.assign({}, ...dropped.map(({ changes }) => changes)), deletes: dropped.some(({ deletes }) => deletes) };
    queryClient.invalidateQueries({ queryKey: ['input-annotations'] });
    recount();
    refresh_inputs(queryClient, { counts: true });
    onMany?.();
    return {
      done: picks.filter((_, i) => answers[i].value),
      failed: failures.length,
      why: `${failures.map(({ reason }) => reason && stale_annotation(reason) === undefined ? errorMessage(reason) : null).find(Boolean)
        ?? 'someone changed them meanwhile'}${stopped.deletes || Object.keys(stopped.changes).length ? ` (${not_saved(stopped)})` : ''}`,
    };
  };
  const now = ({ input, annotation }) => {
    pending.adopt(input.id, annotation);
    return pending.find(input.id, annotation.id) ?? null;
  };
  // Undone, or done again
  const again = async (picks, task, message) => {
    const { failed, why } = await for_each(picks, task);
    toaster.show(failed
      ? { message: `Could not do it for ${plural_number(failed, noun_of(picks))}: ${why}`, intent: Intent.WARNING, icon: 'undo', timeout: 8000 }
      : { message, intent: Intent.NONE, icon: message === 'Undone' ? 'undo' : 'redo', timeout: 2000 }, undo_toast);
    return picks;
  };
  // `verb`: "Deleted". `act`, `back`: do it and undo it, for a pick. They can come before the server's answers: what's done to each
  // annotation stays in order (pendingAnnotations.js). What couldn't be done isn't undone
  // `to()`: where they went, {name, link}
  const together = async (picks, act, back, { verb, icon, to }) => {
    let left = picks;
    const entry = undos.remember({
      inputs: [...new Set(picks.map(({ input }) => input.id))],
      undo: () => again(left, back, 'Undone'), redo: () => again(left, act, 'Done again'),
    });
    const { done, failed, why } = await for_each(picks, act);
    left = done;
    if (done.length === 0) undos.forget(entry);
    const not_all = `the other ${failed}: ${why}`;
    // people don't see these
    const elsewhere = input_id === undefined ? 0 : done.filter(({ input }) => String(input.id) !== String(input_id)).length;
    const where = elsewhere === 0 ? '' : done.length === 1 ? ', on another input' : elsewhere === done.length ? ', on other inputs' : `, ${elsewhere} of them on other inputs`;
    if (done.length > 0 && undos.is_done(entry)) {
      const words = `${verb} ${plural_number(done.length, noun_of(done))}`, end = `${where}${failed ? `. Not ${not_all}` : ''}`, target = to?.();
      said_undo(target ? `${words} to ${target.name}${end}` : `${words}${end}`, entry, icon, target ? createElement(Fragment, null, `${words} to `, target.link, end) : undefined);
    }
    else if (failed) warn(`Could not do it for ${done.length > 0 ? not_all : `${plural_number(failed, noun_of(picks))}: ${why}`}`);
    return done;
  };
  // `as`: as we left it. null, not done: someone else changed it since
  const unless_changed = (input, id, as, task) => changed_since(pending.find(input.id, id), as, user) ? null : task();
  const erase_one = ({ input, annotation }) => {
    now({ input, annotation });
    return unless_changed(input, annotation.id, annotation, () => pending.erase(input.id, annotation.id));
  };
  const restore_one = ({ input, annotation }) => pending.bring_back(input.id, annotation);
  // `labels_of(annotation)`: its new labels
  const relabelMany = async (picks, labels_of) => {
    const changed = picks.map(({ input, annotation }) => ({ input, annotation: now({ input, annotation }) }))
      .filter(({ annotation }) => annotation && !same_value(annotation.labels, labels_of(annotation)))
      .map(pick => ({ ...pick, labels: labels_of(pick.annotation) }));
    if (changed.length === 0) return [];
    return together(changed, ({ input, annotation, labels }) => unless_changed(input, annotation.id, { labels: annotation.labels }, () => pending.change(input.id, annotation.id, { labels })),
      ({ input, annotation, labels }) => unless_changed(input, annotation.id, { labels }, () => pending.change(input.id, annotation.id, { labels: annotation.labels })), { verb: 'Changed the labels of', icon: 'tag' });
  };
  const removeMany = async picks => {
    const left = picks.map(({ input, annotation }) => ({ input, annotation: now({ input, annotation }) })).filter(({ annotation }) => annotation);
    if (left.length === 0) return [];
    return together(left, erase_one, restore_one, { verb: 'Deleted', icon: 'trash' });
  };
  // Copies in the set `group`, that say what they are copies of. `copy_of(pick)`: the fields to create.
  // `link(set)`: to say where they are, for who doesn't see it
  const copyMany = (picks, group, copy_of, { link } = {}) => {
    // pick => its copy, once made
    const copies = new Map();
    // the server makes people's own set with their first annotation
    let target = group;
    return together(picks, pick => {
      const { input } = pick;
      if (copies.has(pick)) return pending.bring_back(input.id, copies.get(pick));
      const { id, saving } = pending.make(input.id, copy_of(pick), { user, own_set_name });
      copies.set(pick, pending.find(input.id, id));
      return saving.then(({ saved, made }) => {
        if (pending.is_signed_in()) onSaved?.(id, saved, made);
        target = made ?? (group.id === saved.group ? group : { ...target, id: saved.group, public_id: saved.set_public_id });
        return saved;
      });
    }, pick => unless_changed(pick.input, copies.get(pick).id, copies.get(pick), () => pending.erase(pick.input.id, copies.get(pick).id)), { verb: 'Copied', icon: 'duplicate', to: link && (() => ({ name: target.name, link: link(target) })) });
  };

  // Drawn together, e.g. pasted: one thing to undo, and to say (`words`). Their ids
  const createMany = (list, words) => {
    let ids = [];
    const entry = undos.together(input_id, () => { ids = list.map(fields => create(fields, { quiet: true }).id); });
    if (entry) say(words, entry);
    return ids;
  };

  return {
    annotations,
    groups: query.data?.groups ?? [],
    // the input's size, when the server knows it
    image_size: query.data?.image_width && query.data?.image_height ? { width: query.data.image_width, height: query.data.image_height } : null,
    isPending: query.isPending && input_id !== undefined && input_id !== null,
    error: query.error,
    refetch: query.refetch,
    // temporary id => the server's
    ids: state.ids,
    // as they are now, for what waited meanwhile
    latest: (id = input_id) => pending.annotations(id),
    create,
    update,
    remove,
    undos,
    can_undo: undos.can_undo(input_id),
    can_redo: undos.can_redo(input_id),
    undoLast: () => over(undos.undo, undos.last(input_id), 'Undone'),
    redoLast: () => over(undos.redo, undos.last_undone(input_id), 'Done again'),
    createMany,
    say,
    // says what made a region, in other words than "Added"
    say_made: (id, words) => say(words, drawings.current.get(id)),
    // what was just done here, and whether it's saved
    said: said[input_id]?.whose === whose ? said[input_id] : null,
    saving: state.saving > 0,
    relabelMany,
    removeMany,
    copyMany,
  };
};
