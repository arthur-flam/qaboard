// The labels people have at hand when they mark regions in a set: on the keys 1-9, and those they used last.
// - The keys: those the set declares, the same for everyone who writes in it. Else each has theirs: the set's most used labels at first, then what
//   they choose. Kept with their account, so that 2 is "truck" tomorrow too. A label they use goes on the next free key; none moves by itself.
// - The last used: forgotten when the page is reloaded. Each person's: the next one to sign in in this tab doesn't see them.
import { useMemo } from "react";
import { create } from "zustand";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { usePrefsStore } from "../stores/prefs";
import { usePerson } from "../hooks/person";
import { ref } from "../publicIds";
import { LABEL_COLORS, labelColor } from "../viewers/media/media";
import { clean_labels, groupLabelsQuery, is_saved_id, NOTHING_TO_MARK } from "./annotations";

export const max_keys = 9;
const max_recent = 20;

const useRecentStore = create()(() => ({}));

const key_of = group => group ? String(ref(group)) : '';
export const without_nothing = labels => labels.filter(label => label !== NOTHING_TO_MARK);
// Of the regions that have it, when they're colored by label: the one of its key. null without a label
export const label_color = (label, keys) => label ? LABEL_COLORS[keys.indexOf(label)] ?? labelColor(label) : null;
// Another main label, in the place of the one it has. The others stay
export const with_main_label = (labels, main) => [main, ...labels.slice(1).filter(label => label !== main)];
// those of the set, in their order, or null
const declared_of = group => {
  const labels = without_nothing(clean_labels(group?.labels ?? []));
  return labels.length > 0 ? labels : null;
};

// => used(group, labels): people gave these labels in this set. Never on the keys of another one, e.g. the one they draw into
const recent_key = (person, id) => JSON.stringify([person, id]);
const useUsed = (project, person) => {
  const queryClient = useQueryClient();
  return (group, labels) => {
    const id = key_of(group), last = recent_key(person, id);
    useRecentStore.setState(state => ({ [last]: clean_labels([...labels, ...(state[last] ?? none)]).slice(0, max_recent) }));
    if (declared_of(group)) return;
    const { annotationLabels, setAnnotationLabels } = usePrefsStore.getState();
    const chosen = annotationLabels?.[id];
    const known = queryClient.getQueryData(groupLabelsQuery(group?.id, '', project).queryKey);
    // its labels aren't known yet: these would be its only ones
    if (!Array.isArray(chosen) && !known && is_saved_id(group?.id)) return;
    const keys = Array.isArray(chosen) ? chosen : without_nothing((known ?? none).map(({ label }) => label)).slice(0, max_keys);
    const next = clean_labels([...keys, ...labels]).slice(0, max_keys);
    if (!Array.isArray(chosen) || next.length !== keys.length) setAnnotationLabels(id, next);
  };
};

export const useLabelKeys = (project, group) => {
  const id = key_of(group);
  const chosen = usePrefsStore(state => state.annotationLabels?.[id]);
  const save = usePrefsStore(state => state.setAnnotationLabels);
  const person = usePerson();
  const recent = useRecentStore(state => state[recent_key(person, id)]) ?? none;
  const query = useQuery(groupLabelsQuery(group?.id, '', project));
  const used = useUsed(project, person);
  const declared = declared_of(group);
  const own = Array.isArray(chosen) ? chosen : null, known = query.data ?? none;
  // (by hand: regions can have the colors of the keys, see useRegions.js)
  const keys = useMemo(() => (declared_of(group) ?? own ?? without_nothing(known.map(({ label }) => label))).slice(0, max_keys), [group, own, known]);
  return {
    // the label of the key 1 first
    keys,
    // the last used first
    recent,
    // the set's own, for everyone, in their order: more than there are keys, maybe. null: people have theirs
    declared,
    // what the keys are isn't known yet
    isPending: !declared && !Array.isArray(chosen) && query.isLoading,
    // people's own
    setKeys: labels => save(id, clean_labels(labels).slice(0, max_keys)),
    used: labels => used(group, labels),
    used_in: used,
    // the set that the first region made has what was said before it had an id
    move: made => {
      const to = key_of(made);
      if (to === id) return;
      // as they are now: it's called once the region is saved, and people used other labels meanwhile
      const now = usePrefsStore.getState().annotationLabels?.[id];
      save(to, Array.isArray(now) ? now.slice(0, max_keys) : keys);
      const last = recent_key(person, to);
      useRecentStore.setState(state => ({ [last]: state[recent_key(person, id)] ?? none }));
    },
  };
};
const none = [];

// What the field suggests for what's typed: [{label, key?, count?, is_new?}], the first being what Enter saves.
// Nothing typed: the last used, that Enter gives again, then the set's own. Else what's typed, as it is, new or not: "car" isn't "car-truck". Then the labels that start with it,
// and those that have it: Tab takes the first of these (`completes`: its index), the arrows any.
export const suggest = (typed, { declared = null, keys = [], recent = [], known = [], taken = [], max = 8 }) => {
  const text = typed.trim().toLowerCase();
  const counts = new Map(known.map(({ label, count }) => [label, count]));
  const all = clean_labels([...recent.slice(0, 1), ...(declared ?? []), ...recent, ...keys, ...counts.keys()]).filter(label => !taken.includes(label) && (label !== NOTHING_TO_MARK || !!text));
  const option = label => ({ label, key: keys.indexOf(label) + 1 || undefined, count: counts.get(label) });
  if (!text) return { options: all.slice(0, max).map(option), completes: null };
  // the case they gave it before
  const exact = all.find(label => label === typed.trim()) ?? all.find(label => label.toLowerCase() === text);
  const longer = all.filter(label => label.toLowerCase() !== text);
  const found = [...longer.filter(label => label.toLowerCase().startsWith(text)), ...longer.filter(label => !label.toLowerCase().startsWith(text) && label.toLowerCase().includes(text))].slice(0, max - 1);
  return {
    options: [exact ? option(exact) : { label: typed.trim(), is_new: true }, ...found.map(option)],
    completes: !exact && found[0]?.toLowerCase().startsWith(text) ? 1 : null,
  };
};
