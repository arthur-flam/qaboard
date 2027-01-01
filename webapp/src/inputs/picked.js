// The regions people ticked in the Annotations panel, to save them as a collection, copy them to a set, relabel or delete them
// together. They stay when people go from image to image, or close the viewer, until they're cleared (or the page is reloaded).
import { create, useStore } from "zustand";
import { useQueryClient } from "@tanstack/react-query";

import { usePerson } from "../hooks/person";
import { has_place, inputAnnotationsKey, region_of } from "./annotations";
import { pending_annotations } from "./pendingAnnotations";
import { member_key } from "./api";

// [person, project] => [{input, annotation, frame}], in the order they were ticked. `frame`: the input's size, when it doesn't say
const usePickedStore = create()(() => ({}));

export const usePicked = project => {
  const queryClient = useQueryClient();
  const person = usePerson(), key = JSON.stringify([person, project]);
  const pending = pending_annotations(queryClient, project, person);
  useStore(pending.store);
  // a region ticked before it was saved got another id since
  const id_of = pick => String(pending.keyOf(pick.annotation.id));
  const ticked = usePickedStore(state => state[key]) ?? none;
  const set = change => usePickedStore.setState(state => ({ [key]: change(state[key] ?? none) }));
  // as the page knows them now: moved, relabeled, or deleted since they were ticked
  const picked = ticked.map(pick => {
    const annotation = pending.find(pick.input.id, pick.annotation.id);
    if (annotation) return { ...pick, annotation };
    const gone = pending.is_deleted(pick.annotation.id) || !!queryClient.getQueryData(inputAnnotationsKey(pick.input.id, project));
    return gone ? null : pick;
  }).filter(Boolean);
  const ids = new Set(picked.map(id_of));
  return {
    picked,
    has: id => ids.has(String(id)),
    add: picks => set(before => [...before.filter(pick => !picks.some(other => id_of(other) === id_of(pick))), ...picks]),
    remove: gone => set(before => before.filter(pick => !gone.map(String).includes(id_of(pick)))),
    clear: () => set(() => none),
  };
};
const none = [];

// An annotation as a collection's member: its input, and the region: a crop in the input's pixels, some time or lines of it, with the
// annotation it came from (`annotation`, {id}: the server checks it, and keeps what it says now). About the whole input: the input. null when it's
// somewhere in an image whose size isn't known
export const crop_member = (input, annotation, size) => {
  if (!input) return null;
  const image_width = annotation.image_width ?? size?.width, image_height = annotation.image_height ?? size?.height;
  if (has_place(annotation) && (!image_width || !image_height)) return null;
  // a box is a box, whatever else it says
  const drawn = region_of({ ...annotation, ...(annotation.type === 'bbox' ? { start: null, end: null } : {}), image_width, image_height });
  if (drawn === null) return { member: { input: input.id }, input };
  const region = { ...drawn, annotation: { id: annotation.public_id ?? annotation.id } };
  return { member: { input: input.id, region }, input: { ...input, region, member_key: member_key({ ...input, region }) } };
};

// A box's labels once `removed` ones are taken from it and `added` ones given to it. One for one, it's a correction ("truk" => "car"): in
// its place, so that a box's main label stays its first
export const relabel = (labels, { added = [], removed = [] }) => {
  const corrected = added.length === 1 && removed.length === 1 && labels.includes(removed[0]);
  return [...new Set(corrected ? labels.map(label => label === removed[0] ? added[0] : label) : [...labels.filter(label => !removed.includes(label)), ...added])];
};
