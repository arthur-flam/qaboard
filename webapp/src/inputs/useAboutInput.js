// What people say of the whole input shown in the viewer: a file of any format, or a folder (AboutInput.jsx shows it).
// - The key of a label replaces the one it has, like on a region: people correct a rating with one key. The same again takes it back. With Shift,
//   it adds a label, or takes it back. "Nothing to mark" and labels exclude each other.
// - What one says goes in the set they write in, in one annotation of theirs about the input: its first label makes it, and it goes with the last
//   one, unless a description is left. The others', and theirs in other sets, are listed: who said what.
// - T makes the file what the keys 1-9 are for, instead of its regions, and opens the field. It stays from input to input, like drawing does:
//   rating 200 files is a digit and an arrow each. Where there are no regions to draw (a folder, a format no viewer opens), the keys always are.
import { useState } from "react";

import { suggest } from "./labelKeys";
import { clean_labels, is_whole, NOTHING_TO_MARK, WHOLE } from "./annotations";

const closed = { field: 0, text: '' };

// `store`: useInputAnnotations'. `group`: the set they write in. `is_shown(annotation)`: its set isn't hidden. `only`: the input has no regions
export const useAboutInput = ({ store, user, group, is_shown, can_write, only, label_keys, onUse }) => {
  const [turned_on, setOn] = useState(false);
  // the field is open: another number each time it opens. `text`: what was typed before it could
  const [{ field, text }, setField] = useState(closed);
  const all = store.annotations.filter(is_whole);
  const mine_of = annotations => annotations.find(a => is_whole(a) && a.group === group?.id && String(a.created_by?.id) === String(user?.id)) ?? null;
  const mine = mine_of(all);
  // as it is now, between two renders: two keys in a row
  const now = () => mine_of(store.latest());
  const say = (next, description) => {
    if (!can_write || !group) return;
    const current = now();
    if (!current) {
      if (next.length === 0 && !description) return;
      onUse?.(group);
      store.create({ type: WHOLE, group: group.id, method: 'manual', labels: next, description });
    } else if (next.join('\n') === current.labels.join('\n') && description === current.description) return;
    else if (next.length === 0 && !description) store.remove(current.id);
    else store.update(current.id, { ...(next.join('\n') !== current.labels.join('\n') ? { labels: next } : {}), ...(description !== current.description ? { description } : {}) });
  };
  const change = labels_of => {
    const current = now();
    say(clean_labels(labels_of(current?.labels ?? [])), current?.description ?? '');
  };
  const add = added => {
    const said = clean_labels(added);
    if (said.length === 0) return;
    const usual = said.filter(label => label !== NOTHING_TO_MARK);
    if (usual.length === 0) return change(() => said);
    label_keys.used(usual);
    change(before => [...before.filter(label => label !== NOTHING_TO_MARK), ...usual]);
  };
  const toggle = label => {
    if (now()?.labels.includes(label)) change(before => before.filter(l => l !== label));
    else add([label]);
  };
  // its main label, in the place of the one it has. The others stay
  const replace = label => {
    if (label === NOTHING_TO_MARK || now()?.labels.includes(label)) return toggle(label);
    label_keys.used([label]);
    change(before => [label, ...before.slice(1).filter(l => l !== NOTHING_TO_MARK)]);
  };
  return {
    all,
    mine,
    labels: mine?.labels ?? [],
    // the others', and theirs in other sets
    others: all.filter(a => a !== mine && is_shown(a)),
    can_write: can_write && !!group,
    // the keys 1-9 are for the file
    active: can_write && (turned_on || only),
    turned_on: can_write && turned_on,
    setOn,
    field,
    field_text: text,
    openField: (typed = '') => { setOn(true); setField(now => ({ field: now.field + 1, text: typed })); },
    closeField: () => setField(closed),
    add,
    toggle,
    replace,
    // typed before there was a field, and entered: several, separated by commas. In the case they gave it before, like the field's
    enter: typed => {
      setOn(true);
      add(typed.split(',').filter(part => part.trim()).map(part => suggest(part, label_keys).options[0].label));
    },
    toggleNothing: () => toggle(NOTHING_TO_MARK),
    describe: description => say(now()?.labels ?? [], description.trim()),
  };
};
