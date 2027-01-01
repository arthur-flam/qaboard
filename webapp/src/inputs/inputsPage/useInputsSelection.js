// The inputs selected on the Inputs page: by hand in the grid, or all those that match the filters: their ids, up to what a collection holds, without every
// input loaded (GET /inputs?fields=id, gridSelection.js). The dialogs work from ids
import { useEffect, useRef, useState } from "react";
import { Intent } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { toaster } from "../../toaster";
import { fetchMatchingIds, filters_key, max_collection_inputs, selection_provenance } from "../api";
import { empty_selection, select_matching, selected_inputs } from "../gridSelection";

// `loaded`: the inputs the page has. `count`: how many match, once they're counted (`is_counted`)
export const useInputsSelection = ({ project, filters, set_name, loaded, count, is_counted }) => {
  const [selection, setSelection] = useState(empty_selection);
  const loaded_by_id = new Map(loaded.map(i => [i.id, i]));
  const ids = [...selection.selected.keys()];
  const inputs = selected_inputs(selection, loaded_by_id);
  const key = filters_key(filters);
  const current_key = useRef(key);
  useEffect(() => { current_key.current = key; }, [key]);
  const matching_now = { key, filters: { ...filters, annotation_set_name: set_name } };
  // every input the filters match, whichever way people selected them
  const change = next => setSelection(!next.matching && is_counted && count > 0 && next.selected.size === count && loaded.length >= count && loaded.every(i => next.selected.has(i.id))
    ? { ...next, matching: { ...matching_now, count } } : next);
  const [selecting, setSelecting] = useState(false);
  const selectAll = async () => {
    if (!is_counted || count === 0 || selecting) return;
    if (loaded.length >= count) return change({ selected: loaded_by_id, anchor: null });
    setSelecting(true);
    try {
      const { ids: matching, too_many, max } = await fetchMatchingIds(project, filters);
      // the filters changed meanwhile: that answer is for the old ones
      if (current_key.current !== key) return;
      if (too_many) {
        toaster.show({ message: `These filters match more than ${max.toLocaleString('en')} inputs, the most a collection holds: narrow them.`, intent: Intent.WARNING, icon: 'filter', timeout: 6000 });
        return;
      }
      setSelection(select_matching(matching, loaded_by_id, matching_now));
    } catch (error) {
      toaster.show({ message: `Could not select every matching input: ${errorMessage(error)}`, intent: Intent.DANGER, icon: 'error' });
    } finally {
      setSelecting(false);
    }
  };
  return {
    selection, change, ids, inputs, selectAll, selecting,
    count: ids.length,
    is_all: !!selection.matching && selection.matching.key === key && selection.matching.count === count && ids.length === count,
    too_many: count > max_collection_inputs,
    clear: () => setSelection(empty_selection),
    // what the dialogs prefill as the version's notes
    provenance: selection_provenance({ count: ids.length, filters: matching_now.filters, matching: selection.matching }),
    filters: matching_now.filters,
  };
};
