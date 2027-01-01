import { useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";

import { usePerson } from "../../hooks/person";
import { inputAnnotationsKey } from "../annotations";
import { pending_annotations } from "../pendingAnnotations";

// The list as people have changed it since it was loaded: relabeled, moved, or deleted. It isn't asked again: what they fix stays where it was.
// `items`: by index, undefined for those that aren't loaded
export const useLatest = (project, items, loaded_at) => {
  const queryClient = useQueryClient();
  const person = usePerson();
  const changes = useStore(pending_annotations(queryClient, project, person).store);
  return useMemo(() => {
    const pending = pending_annotations(queryClient, project, person);
    const is_deleted = a => {
      if (pending.is_deleted(a.id)) return true;
      const state = queryClient.getQueryState(inputAnnotationsKey(a.input_id, project));
      return !!state?.data && state.dataUpdatedAt > loaded_at && !state.data.annotations.some(other => other.id === a.id);
    };
    const latest = a => {
      const known = a && pending.find(a.input_id, a.id);
      return known && known.version >= a.version ? { ...a, ...known, input: a.input, input_id: a.input_id, group_count: a.group_count } : a;
    };
    // `changes` is what `pending` reads: nothing to lay over the list without any
    return { items: changes ? items.map(latest) : items, latest, is_deleted };
  }, [items, loaded_at, changes, project, person, queryClient]);
};
