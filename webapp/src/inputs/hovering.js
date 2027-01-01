// The region pointed at, in the list or in the viewer: both show it. Apart from the editor's state, as pointing at regions is all people do
// while they look: only what shows it renders again, not the whole viewer and its panel.
import { useEffect, useState } from "react";
import { createStore, useStore } from "zustand";

// `saved_id(id)`: a region's id, when it was pointed at before it was saved. Forgotten on another input
export const useHovering = (input_id, saved_id) => {
  const [store] = useState(() => createStore(() => ({ id: null })));
  useEffect(() => () => store.setState({ id: null }), [store, input_id]);
  return { store, saved_id, set: id => store.setState({ id }) };
};
// `hovering`: the editor's. => the region's id, or null
export const useHovered = ({ store, saved_id }) => saved_id(useStore(store, state => state.id));
export const useIsHovered = ({ store, saved_id }, id) => useStore(store, state => state.id !== null && saved_id(state.id) === id);
