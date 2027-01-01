// The regions of QA-Board's sets, as the viewer shows them: `editableRegions` in docs/design/annotations-editor.md. The same array as long as
// they're the same (by hand: the compiler leaves functions that call no hook as they are): Monaco and the image viewer draw them all again when it's another one.
import { useMemo } from "react";

import { annotation_region, group_owner, has_lines, has_place, is_whole } from "./annotations";
import { label_color } from "./labelKeys";

// `size`: the input's, in whose pixels are the annotations that don't say. On an image without it, nothing is moved
export const can_edit_region = (a, group, { media, size }) => a.can_edit !== false && !!group?.can_edit && (media !== 'image' || !!size);
// Not placed when it's unknown (never in the preview's pixels)
const is_placeable = (a, { media, size }) => is_whole(a) || !has_place(a) || media === 'video' || !!(a.image_width && a.image_height) || !!size;

// `sets`: useSets'. `selected`: shown even when its set isn't. `ticked`: the ids of those ticked, a string. `color_keys`: the labels on the keys when they're colored by label, null by set
// {regions, unplaced: how many aren't shown, as the size of the input isn't known}
export const useRegions = ({ annotations, sets: { shown_ids, group_of, colors }, media, size, selected, ticked, color_keys }) => {
  // (another one selected isn't another list)
  const hidden = annotations.find(a => a.id === selected && !shown_ids.has(a.group))?.id;
  return useMemo(() => {
    const placed = annotations.filter(a => is_placeable(a, { media, size })), ticks = new Set(ticked.split(','));
    const regions = placed
      // (scripts may say anything of any file, e.g. lines of an image)
      .filter(a => (shown_ids.has(a.group) || a.id === hidden) && !is_whole(a) && has_lines(a) === (media === 'text'))
      .map(a => {
        const group = group_of(a.group);
        return {
          ...annotation_region(a, { color: a.color ?? (color_keys && label_color(a.labels[0], color_keys)) ?? colors[a.group], fallback_size: size, editable: can_edit_region(a, group, { media, size }) }),
          ticked: ticks.has(String(a.id)),
          // whose it is, when people point at it: like the layers of run viewers
          layer: group ? { label: group.name, owner: group.mine ? 'yours' : `by ${group_owner(group)}` } : undefined,
        };
      });
    return { regions, unplaced: annotations.length - placed.length };
  }, [annotations, shown_ids, group_of, colors, media, size, hidden, ticked, color_keys]);
};
