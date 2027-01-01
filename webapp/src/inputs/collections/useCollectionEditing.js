// Editing a collection on its page: what people remove from it is a draft (draft.js) until they save the next version. Leaving with one asks first.
// When someone saved meanwhile, the server answers 409 (`conflict`): people reload, or save theirs on top.
import { useEffect, useEffectEvent, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { ref } from "../../publicIds";
import { useLeaveGuard } from "../../routing/useLeaveGuard";
import { toaster } from "../../toaster";
import { collectionQuery, conflict_data, creator_name, fetchMembers, inputs_path, is_conflict, member_of, members_words, next_members, pretty_name } from "../api";
import { empty_selection, item_key } from "../gridSelection";
import { draftOf, new_draft, setDraft, useDraft } from "./draft";

// `collection`: undefined while it loads. `version`: the one shown, `version_param`: the address's, null for the latest. `actions`: useCollectionActions'.
// `showLatest()`: once it's saved, or reloaded
export const useCollectionEditing = ({ project, collection, version, version_param, selection, setSelection, actions, showLatest }) => {
  const queryClient = useQueryClient();
  const latest = collection?.latest_version;
  const from = version === latest ? null : version;
  const draft = useDraft(collection);
  // with nothing removed yet, people can go to another version: they edit the one they see
  const editing = draft && draft.removed.size === 0 ? { ...draft, from } : draft;
  const removed = editing?.removed ?? new Map();
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(null);

  // where people pick inputs to add: the draft goes with them
  const adding = collection && inputs_path(project, { add_to: ref(collection) });
  const guard = useLeaveGuard(editing?.removed.size > 0, ({ pathname, search }) => `${pathname}${search}` === adding
    || (pathname === window.location.pathname && (new URLSearchParams(search).get('version') ?? '') === String(version_param ?? '')));
  // nothing to keep: editing ends with the page
  const endEditing = useEffectEvent(() => { if (collection && !draftOf(collection)?.removed.size) setDraft(collection, null); });
  useEffect(() => () => endEditing(), []);

  const setEditing = next => setDraft(collection, next);
  const start = () => setEditing(new_draft(latest, from));
  const removeSelected = () => {
    setEditing({ ...(editing ?? new_draft(latest, from)), removed: new Map([...removed, ...selection.selected]) });
    setSelection(empty_selection);
  };
  const restoreSelected = () => {
    const next = new Map(removed);
    for (const key of selection.selected.keys()) next.delete(key);
    setEditing({ ...editing, removed: next });
    setSelection(empty_selection);
  };
  const setNotes = notes => setEditing({ ...editing, notes });
  const cancel = () => {
    guard.release();
    setEditing(null);
    setSelection(empty_selection);
  };
  const reload = () => {
    guard.release();
    setConflict(null);
    setEditing(null);
    actions.refresh(collection);
    showLatest();
  };
  const save = async base_version => {
    setSaving(true);
    try {
      // what someone saved meanwhile is kept: these changes go on top. But when people edit an older version, theirs is made from that one
      const members = await fetchMembers(collection.id, editing.from ?? base_version, { project });
      const left_out = members.filter(member => removed.has(item_key(member)));
      if (left_out.length === 0) {
        toaster.show({ message: `@${base_version} has none of them anymore: nothing to save.`, intent: Intent.PRIMARY, icon: 'info-sign', timeout: 6000 });
        reload();
        return;
      }
      const inputs = next_members(members.map(member_of), { removed: [...removed.keys()] });
      const saved = await actions.save(collection, { inputs, base_version, notes: editing.notes.trim() || `Removed ${members_words(left_out)}` });
      const new_version = saved?.latest_version ?? base_version + 1;
      toaster.show({ message: `Saved ${pretty_name(collection.name)}@${new_version}, with ${members_words(inputs)}`, intent: Intent.SUCCESS, icon: 'floppy-disk', timeout: 5000 });
      guard.release();
      setEditing(null);
      setConflict(null);
      showLatest();
    } catch (err) {
      if (is_conflict(err)) {
        const fresh = await queryClient.fetchQuery({ ...collectionQuery(ref(collection), null, project), staleTime: 0 }).catch(() => null);
        setConflict({ latest: conflict_data(err).latest_version ?? fresh?.latest_version ?? null, by: creator_name(fresh?.version ?? fresh) });
      }
    } finally {
      setSaving(false);
    }
  };
  return { editing, removed, adding, guard, saving, conflict, start, removeSelected, restoreSelected, setNotes, cancel, save, reload };
};
