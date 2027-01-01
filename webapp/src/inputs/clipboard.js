// Regions copied, to the same input or another one: what's kept of them, whether they can go there, and where.
import { create } from "zustand";

import { placeShape } from "../image-viewer/regionEditing";
import { shapeOf } from "../image-viewer/shapes";
import { copy_fields, has_lines, has_place, has_time, is_point, is_polygon, is_whole, REGION_FIELDS, type_of } from "./annotations";
import { fit_time } from "./useShownFile";

// What Ctrl+C copied, for Ctrl+V on this input or another: {items: [the fields to create], from: the input's id, pasted: how many times there,
// person: who did, the next one to sign in doesn't paste it}
export const useClipboard = create()(() => ({ items: [], from: null, pasted: 0, person: '' }));

// The fields to create another one, in `group` (its id)
export const copied_fields = (a, group) => ({
  group, method: 'manual', type: type_of(a), labels: a.labels, description: a.description, color: a.color,
  ...Object.fromEntries([...REGION_FIELDS, 'image_width', 'image_height'].filter(key => a[key] !== null && a[key] !== undefined).map(key => [key, a[key]])),
});

// Those of a copy in the set `group`, that says what it's a copy of. `from`: its set. `size`: its image's, when it doesn't say
export const copied_to = (group, a, { from, size }) => {
  const fields = copy_fields(a, from, group);
  return { ...fields, image_width: fields.image_width ?? size?.width, image_height: fields.image_height ?? size?.height };
};

// Whether it can go on this kind of file: a box is for a picture, a time for what plays. Outlines and points are for images
export const fits_on = (media, fields) => {
  if (is_whole(fields) || has_lines(fields)) return false;
  if (media === 'audio') return has_time(fields) && !has_place(fields);
  if (media === 'image') return has_place(fields) && !has_time(fields);
  return media === 'video' && !is_polygon(fields) && !is_point(fields);
};

// Where it goes there: at the same place, inside the input. `shift`: a bit further, that many times, to see it where it comes from.
// `size`: the input's, when it's known. `playing`: what plays there. `time`: where to put it
export const placed = (fields, { size = null, playing = null, shift = 0, time } = {}) => {
  const in_size = size ?? (fields.image_width ? { width: fields.image_width, height: fields.image_height } : null);
  // at another time of a video, it's at the same place: people follow an object
  const elsewhere = has_time(fields) && Number.isFinite(time) && time !== fields.start;
  const step = in_size && !elsewhere ? Math.max(4, Math.round(Math.max(in_size.width, in_size.height) / 60)) * shift : 0;
  const length = fields.end - fields.start;
  const start = Number.isFinite(time) ? time : fields.start;
  return {
    ...fields,
    ...(has_place(fields) ? { ...placeShape(shapeOf(fields), step, step, in_size), image_width: in_size?.width, image_height: in_size?.height } : {}),
    ...(has_time(fields) ? fit_time(playing, { start: playing ? Math.max(0, Math.min(start, playing.duration - length)) : start, end: start + length }) : {}),
  };
};
