// Copies of regions: in the set people write in, to another place, to another input (Ctrl+C, Ctrl+V), from the input before. What's copied, and where
// it goes: clipboard.js.
import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Intent } from "@blueprintjs/core";

import { toaster } from "../toaster";
import { errorMessage } from "../api/http";
import { usePerson } from "../hooks/person";
import { plural_number } from "../utils/plural";
import { ctrl_key } from "../utils/keyNames";
import { annotation_label, inputAnnotationsQuery, is_whole, REGION_FIELDS, same_region } from "./annotations";
import { copied_fields, copied_to, fits_on, placed, useClipboard } from "./clipboard";

// `can_edit(annotation)`, `find(id)`: of the input shown. `select(id)`: what was made. `store`, `file`, `sets`, `about`: as for useDrawing
export const useCopies = ({ project, input, store, file, sets, about, ticks, can_draw, can_edit, find, select }) => {
  const person = usePerson();
  const queryClient = useQueryClient();
  const { media, playing, frame } = file;
  const { draw_group } = sets;
  const in_my_set = a => copied_to(draw_group, a, { from: sets.group_of(a.group), size: frame.size });

  // Someone else's, in the set people write in
  const can_copy = a => !!draw_group && (is_whole(a) ? about.can_write : can_draw);
  const copy = a => {
    if (!can_copy(a)) return;
    sets.used(draw_group);
    const { id } = store.create(in_my_set(a), { quiet: true });
    store.say_made(id, `Copied to ${draw_group.name}`);
    select(id);
  };

  const plain_copy = a => copied_fields(a, can_edit(a) ? a.group : draw_group?.id);
  const duplicate = (id, rect) => {
    const a = find(id);
    if (!a || !can_draw) return null;
    const copied = can_edit(a) ? plain_copy(a) : in_my_set(a);
    const made = store.create({ ...copied, ...Object.fromEntries(REGION_FIELDS.filter(key => (rect?.[key] ?? null) !== null).map(key => [key, rect[key]])) });
    select(made.id);
    return made.id;
  };
  // (those ticked with it too)
  const copySelected = id => {
    const ticked = store.annotations.filter(a => ticks.has(a.id));
    const chosen = ticked.some(a => a.id === id) ? ticked : [find(id)].filter(Boolean);
    if (chosen.length === 0) return;
    useClipboard.setState({ items: chosen.map(plain_copy), from: input.id, pasted: 0, person });
    store.say(`Copied ${chosen.length > 1 ? plural_number(chosen.length, 'region') : annotation_label(chosen[0]) || 'the region'}: ${ctrl_key}+V pastes, on other inputs too`);
  };
  const put = (fields, more) => placed({ ...fields, group: draw_group.id }, { size: frame.size, playing, ...more });
  const paste = ({ time } = {}) => {
    const { items: copied, from, pasted, person: copied_by } = useClipboard.getState();
    const items = copied_by === person ? copied.filter(fields => fits_on(media, fields)) : [];
    if (items.length === 0 || !can_draw || !draw_group) return false;
    const here = String(from) === String(input.id);
    if (here) useClipboard.setState({ pasted: pasted + 1 });
    sets.used(draw_group);
    const ids = store.createMany(items.map(fields => put(fields, { shift: here ? pasted + 1 : 0, time: items.length === 1 ? time : undefined })), `Pasted ${plural_number(items.length, 'region')}`);
    select(ids.length === 1 ? ids[0] : null);
    return true;
  };

  // The regions of another input, the one before, in the set drawn into: for a camera that doesn't move
  const copying = useRef(false);
  const copy_missing = async other => {
    await queryClient.fetchQuery(inputAnnotationsQuery(other.id, project));
    // with what isn't saved yet: people were just there
    const theirs = store.latest(other.id).filter(a => String(a.group) === String(draw_group.id) && fits_on(media, a));
    const here = store.latest();
    const missing = theirs.map(a => put(plain_copy(a))).filter(fields => !here.some(a => a.group === draw_group.id && same_region(a, fields)));
    if (missing.length === 0) return store.say(theirs.length ? 'It already has the regions of the previous input' : `The previous input has no regions in ${draw_group.name}`);
    store.createMany(missing, `Copied ${plural_number(missing.length, 'region')} from the previous input`);
  };
  const copyFrom = other => {
    if (!other || !can_draw || !draw_group || copying.current) return undefined;
    copying.current = true;
    return copy_missing(other)
      .catch(error => { toaster.show({ message: `Could not copy the regions of the previous input: ${errorMessage(error)}`, intent: Intent.WARNING, timeout: 8000 }); })
      .finally(() => { copying.current = false; });
  };
  return { can_copy, copy, duplicate, copySelected, paste, copyFrom };
};
