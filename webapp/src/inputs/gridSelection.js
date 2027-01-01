// Selecting in a grid. A click on a tile opens it, whatever is selected. To select:
// - its checkbox, or ctrl/cmd+click on it: adds it, or removes it
// - shift and a click, on the checkbox or the tile: adds all those from the last one clicked (useGridSelection.js)
// (useTileGrid.js has the keyboard's ways)
// The selection is {selected: Map(id => input), anchor: index of the last one picked, or null, matching?}.
// `item_at(index)`: the input at an index of the grid, undefined while its page isn't loaded.
// After "Select all N matching", `selected` also has the ids of inputs that aren't loaded (Map(id => null)), and
// `matching` says which filters they matched: {key, filters, count}. Adding or removing one keeps it.

export const empty_selection = { selected: new Map(), anchor: null };

// What selections are keyed by: the input's id, or for a collection's member about a region of its input (a crop),
// its member_key (src/inputs/api.js): the same input with two regions is two tiles
export const item_key = item => item?.member_key ?? item?.id;

export const pick_in_selection = (state, index, item_at) => {
  const item = item_at(index);
  if (!item) return state;
  const selected = new Map(state.selected);
  if (selected.has(item_key(item))) selected.delete(item_key(item));
  else selected.set(item_key(item), item);
  return { ...state, selected, anchor: index };
};

// The selected inputs that are loaded (those of "Select all matching" may not be), in the selection's order
export const selected_inputs = (selection, loaded_by_id) => {
  const found = [];
  for (const [id, input] of selection.selected) {
    const it = input ?? loaded_by_id.get(id);
    if (it) found.push(it);
  }
  return found;
};

// Where the arrow keys move the focus in a grid of `columns`
export const move_focus = (index, key, { count, columns }) => {
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, Home: -Infinity, End: Infinity, PageUp: -columns * 4, PageDown: columns * 4 }[key];
  if (step === undefined) return null;
  return Math.min(Math.max(0, (index ?? 0) + step), Math.max(0, count - 1));
};
