// The regions ticked in the panel and in the viewer, and what people do with them together, on all the inputs they're from (picked.js keeps them).
import { has_box, is_saved_id } from "./annotations";
import { copied_to } from "./clipboard";
import { usePicked } from "./picked";

// `find(id)`: an annotation of the input shown. `size`: the input's. `store`, `sets`, `does`: as for useDrawing. `selected`: the id of the one selected
export const useTicks = ({ project, input, user, size, store, sets, find, selected, does }) => {
  const picked = usePicked(project);
  const { group_of, draw_group } = sets;

  // Once it's saved, and where it is in the image is known
  const can_tick = a => !!user?.is_logged && !!a && is_saved_id(a.id) && (!has_box(a) || !!(a.image_width || size));
  // those that can be, and aren't yet
  const tick = annotations => picked.add(annotations.filter(a => can_tick(a) && !picked.has(a.id)).map(a => ({ input, annotation: a, frame: size, set_name: group_of(a.group)?.name })));
  const toggle = id => picked.has(id) ? picked.remove([id]) : tick([find(id)]);

  // in the sets they can edit
  const can_change = ({ annotation: a }) => a.can_edit !== false && (group_of(a.group)?.can_edit ?? true);
  // Those of the input shown, that they can change: what the keys act on, rather than on what people don't see
  const here = picked.picked.filter(pick => String(pick.input.id) === String(input?.id) && can_change(pick));

  const copyMany = async picks => {
    sets.used(draw_group);
    await store.copyMany(picks, draw_group, ({ annotation, frame }) => copied_to(draw_group, annotation, { from: group_of(annotation.group), size: frame }));
  };
  const relabelMany = (picks, labels_of) => store.relabelMany(picks, a => labels_of(a.labels));
  const removeMany = async picks => {
    if (picks.some(pick => pick.annotation.id === selected)) does({ type: 'unselect' });
    picked.remove((await store.removeMany(picks)).map(pick => pick.annotation.id));
  };
  // What's ticked on the input shown goes together. => whether there was something
  const removeHere = () => {
    if (here.length === 0) return false;
    removeMany(here);
    return true;
  };
  return { ...picked, can_tick, tick, toggle, can_change, here, copyMany, relabelMany, removeMany, removeHere };
};
