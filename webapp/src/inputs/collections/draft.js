// The changes of a collection that people didn't save yet: what to remove from it. Kept apart from its page, as people go to the Inputs page
// to add some (?add_to=): one version is saved with both.
//   {removed: Map(member key => its input), notes, base_version: the latest version when they started, from: the version edited when it's an older one}
import { create } from "zustand";

import { ref } from "../../publicIds";
import { members_words } from "../api";

const useDrafts = create(() => ({}));

export const new_draft = (latest, from = null) => ({ removed: new Map(), notes: '', base_version: latest, from });
export const setDraft = (collection, draft) => useDrafts.setState({ [ref(collection)]: draft ?? undefined });
export const draftOf = collection => useDrafts.getState()[ref(collection)] ?? null;
// The page that edits it: its version, in the address (none: the latest)
export const draft_version = draft => draft?.from ?? '';
export const edits_version = (draft, version) => String(version || draft.base_version) === String(draft.from ?? draft.base_version);
export const useDraft = collection => useDrafts(state => collection ? state[ref(collection)] ?? null : null);

// "2 inputs and 1 region"
export const removed_words = draft => members_words([...draft.removed.values()]);
