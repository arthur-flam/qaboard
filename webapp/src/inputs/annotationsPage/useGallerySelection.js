// The annotations selected in the gallery, at most `max_selected`: what's done to them is one request each, or a few hundred at once
import { useGridSelection } from "../useGridSelection";

export const max_selected = 1000;

// `list_key`: which list it is: with other filters, nothing is selected. `latest`: useLatest's, for those the list hasn't loaded too
export const useGallerySelection = ({ list_key, paged, items, latest, is_deleted }) => {
  const picked = useGridSelection({ of: list_key, list_key, paged, items, noun: 'annotation', max: max_selected, can_take: a => !is_deleted(a) });
  const { selection, selectable } = picked;
  const selected = [...selection.selected.values()].map(latest).filter(a => !is_deleted(a));
  return { ...picked, selected, is_all: selected.length >= selectable - items.slice(0, selectable).filter(a => a && is_deleted(a)).length };
};
