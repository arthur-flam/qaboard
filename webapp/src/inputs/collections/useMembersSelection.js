// The inputs, or regions of them, selected in a collection's version: by hand in the grid, or all those its filters keep, also those not loaded yet
import { useEffect, useRef, useState } from "react";
import { Intent } from "@blueprintjs/core";

import { errorMessage } from "../../api/http";
import { toaster } from "../../toaster";
import { fetchMembers } from "../api";
import { empty_selection, item_key } from "../gridSelection";

// `loaded`: the members the page has, `count`: how many there are. `params`: what filters them (filters_params)
export const useMembersSelection = ({ project, id, version, params, loaded, count }) => {
  const [selection, setSelection] = useState(empty_selection);
  const [selecting, setSelecting] = useState(false);
  // another version: other inputs
  const [of, setOf] = useState(version);
  if (version !== of) {
    setOf(version);
    setSelection(empty_selection);
  }
  const key = JSON.stringify([id, version, params]);
  const current_key = useRef(key);
  useEffect(() => { current_key.current = key; }, [key]);
  const selectAll = async () => {
    if (count === 0 || selecting) return;
    setSelecting(true);
    try {
      const members = loaded.length >= count ? loaded : await fetchMembers(id, version, { project, filters: params });
      // (other filters meanwhile: that answer is for the old ones)
      if (current_key.current === key) setSelection({ selected: new Map(members.map(member => [item_key(member), member])), anchor: null });
    } catch (error) {
      toaster.show({ message: `Could not select all of them: ${errorMessage(error)}`, intent: Intent.DANGER, icon: 'error' });
    } finally {
      setSelecting(false);
    }
  };
  return { selection, setSelection, selected: [...selection.selected.values()], selectAll, selecting };
};
