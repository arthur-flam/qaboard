// The inputs selected on the Inputs page: by hand in the grid, also with other filters, or all those that match: their ids, up to what a collection holds, without every
// input loaded (GET /inputs?fields=id). The dialogs work from ids
import { fetchMatchingIds, filters_key, max_collection_inputs, selection_provenance } from "../api";
import { selected_inputs } from "../gridSelection";
import { useGridSelection } from "../useGridSelection";

// `paged`: usePagedInputs'. `is_counted`: whether its count is what matches
export const useInputsSelection = ({ project, filters, set_name, paged, is_counted }) => {
  const { loaded, count } = paged;
  const loaded_by_id = new Map(loaded.map(i => [i.id, i]));
  const key = filters_key(filters);
  const matching_now = { key, filters: { ...filters, annotation_set_name: set_name } };
  const picked = useGridSelection({
    of: project, list_key: JSON.stringify([project, key]), paged, noun: 'input', max: max_collection_inputs, is_ready: is_counted,
    loadAll: async () => {
      const { ids, too_many, max } = await fetchMatchingIds(project, filters);
      return too_many ? { problem: `These filters match more than ${max.toLocaleString('en')} inputs, the most a collection holds: narrow them.` } : { ids, matching: { ...matching_now, count: ids.length } };
    },
    // every input the filters match, whichever way people selected them
    settle: next => !next.matching && is_counted && count > 0 && next.selected.size === count && loaded.length >= count && loaded.every(i => next.selected.has(i.id))
      ? { ...next, matching: { ...matching_now, count } } : next,
  });
  const { selection } = picked;
  const ids = [...selection.selected.keys()];
  const inputs = selected_inputs(selection, loaded_by_id);
  return {
    ...picked, ids, inputs,
    count: ids.length,
    // those that only have an id: the dialogs are fine with it, what needs the inputs themselves isn't
    not_loaded: ids.length - inputs.length,
    is_all: !!selection.matching && selection.matching.key === key && selection.matching.count === count && ids.length === count,
    too_many: count > max_collection_inputs,
    // what the dialogs prefill as the version's notes
    provenance: selection_provenance({ count: ids.length, filters: matching_now.filters, matching: selection.matching }),
    filters: matching_now.filters,
  };
};
