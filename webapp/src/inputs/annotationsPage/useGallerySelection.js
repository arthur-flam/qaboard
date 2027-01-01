// The annotations selected in the gallery. "Select all" loads them, a page after the other, up to `max_selected`
import { useState } from "react";

import { empty_selection, select_all } from "../gridSelection";

export const max_selected = 1000;

// `list_key`: which list it is: other filters, nothing is selected. `items`: as useLatest has them
export const useGallerySelection = ({ list_key, paged, items, is_deleted }) => {
  const { count, loadMore, hasNextPage, isFetching, next_error, retryNext } = paged;
  const [selection, setSelection] = useState(empty_selection);
  const [seen_key, setSeenKey] = useState(list_key);
  // how many to select, once they are loaded
  const [selecting, setSelecting] = useState(null);
  if (seen_key !== list_key) {
    setSeenKey(list_key);
    setSelection(empty_selection);
    setSelecting(null);
  }
  const selectable = Math.min(count, max_selected);
  const selectAll = () => {
    if (paged.isPlaceholderData || count === 0) return;
    if (next_error) retryNext();
    setSelecting(selectable);
    loadMore(selectable - 1);
  };
  // those loaded from the start: others can be, further
  const hole = items.indexOf(undefined);
  const loaded = hole < 0 ? items.length : hole;
  if (selecting !== null && (loaded >= selecting || (hole < 0 && !hasNextPage) || (next_error && !isFetching))) {
    setSelecting(null);
    setSelection(select_all(Math.min(selecting, loaded), at => items[at] && !is_deleted(items[at]) ? items[at] : undefined));
  }
  const selected = [...selection.selected.values()].map(a => items.find(item => item?.id === a.id) ?? a).filter(a => !is_deleted(a));
  return {
    selection, setSelection, selected, selectAll, selecting: selecting !== null, clear: () => setSelection(empty_selection),
    is_all: selecting === null && selected.length >= selectable - items.slice(0, selectable).filter(a => a && is_deleted(a)).length,
  };
};
