// What people opened the input for: an annotation (an address, the gallery), or a region as a collection has it, that shows as it was then even
// when its annotation moved since. It stands out until they draw or select another one.
import { useState } from "react";

import { shapeOf } from "../image-viewer/shapes";
import { annotation_label, has_lines, has_place, has_time, same_region } from "./annotations";
import { names_set } from "./annotationsPage/browse";

// of a side of the image: smaller, a region opened is zoomed on
const SMALL = 0.2;

// `came_for`: the annotation, its public id or its integer one. `regions`: those of QA-Board that the viewer shows. `size`: the input's.
// `annotations`, `selected`, `brought`, `drawing`: the editor's.
// {region: to show too, or null, id: of what they came for, spotlit: the same while it stands out, focus: the viewer's `focusRegion`, or null}
export const useOpenedRegion = ({ input, media, came_for, annotations, regions, size, selected, brought, drawing }) => {
  const opened = input?.region && (has_place(input.region) || has_time(input.region) || has_lines(input.region)) ? input.region : null;
  const annotation = opened && regions.find(region => (region.id === opened.annotation?.id || same_region(region, opened)) && same_region(region, opened));
  const opened_size = opened && (opened.image_width ? { width: opened.image_width, height: opened.image_height } : size);
  const region = media === 'image' && opened && !has_time(opened) && has_place(opened) && !annotation && opened_size ? {
    ...shapeOf(opened), id: 'opened', imageWidth: opened_size.width, imageHeight: opened_size.height, label: opened.annotation ? annotation_label(opened.annotation) : undefined, readOnly: true, passive: true,
  } : null;

  const came_id = came_for ? annotations.find(a => names_set(String(came_for), a))?.id : null;
  // (one they selected themselves doesn't stand out: the address names it too)
  const id = (selected === null || brought === selected ? came_id : null) ?? annotation?.id ?? region?.id ?? null;
  const spotlit = id !== null && !drawing && (selected === null || selected === id) ? id : null;

  // In view: large enough to be seen, if it's small. The gallery's are already (focusOn)
  const shape = annotation ?? region;
  const frame = shape?.imageWidth ? { width: shape.imageWidth, height: shape.imageHeight } : opened_size;
  const reveal = !!shape && !!frame && Math.max((shape.w ?? 0) / frame.width, (shape.h ?? 0) / frame.height) >= SMALL;
  // (sounds and videos would play)
  const plays = media === 'audio' || media === 'video';
  // another region of the same image can have the same id
  const key = !shape || plays ? null : [input.id, shape.id, opened.x, opened.y, opened.w, opened.h, opened.first_line, reveal].join();
  const [focus, setFocus] = useState(null);
  if ((focus?.key ?? null) !== key) setFocus(key === null ? null : { id: shape.id, reveal, key });
  return { region, id, spotlit, focus };
};
