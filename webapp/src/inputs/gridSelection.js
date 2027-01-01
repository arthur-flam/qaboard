// Selecting in a grid. A click on a tile opens it, whatever is selected. To select:
// - its checkbox, or ctrl/cmd+click on it: adds it, or removes it
// - shift and a click, on the checkbox or the tile: adds all those from the last one clicked
// (useTileGrid.js has the keyboard's ways)
// The selection is {selected: Map(id => input), anchor: index of the last one picked, or null, matching?}.
// `item_at(index)`: the input at an index of the grid, undefined while its page isn't loaded (ranges skip them).
// After "Select all N matching", `selected` also has the ids of inputs that aren't loaded (Map(id => null)), and
// `matching` says which filters they matched: {key, filters, count}. Adding or removing one keeps it.

export const empty_selection = { selected: new Map(), anchor: null };

// What selections are keyed by: the input's id, or for a collection's member about a region of its input (a crop),
// its member_key (src/inputs/api.js): the same input with two regions is two tiles
export const item_key = item => item?.member_key ?? item?.id;

const range = (from, to) => {
  const [start, end] = from <= to ? [from, to] : [to, from];
  return Array.from({ length: end - start + 1 }, (_, i) => start + i);
};

// `shift`: from the last one clicked to this one, when there is one
export const pick_in_selection = (state, index, item_at, { shift = false } = {}) => {
  const item = item_at(index);
  if (!item) return state;
  const selected = new Map(state.selected);
  const matching = state.matching ? { matching: state.matching } : {};
  if (shift && state.anchor !== null) {
    for (const i of range(state.anchor, index)) {
      const it = item_at(i);
      if (it) selected.set(item_key(it), it);
    }
    // the anchor stays: other shift+clicks start from it too
    return { selected, anchor: state.anchor, ...matching };
  }
  if (selected.has(item_key(item))) selected.delete(item_key(item));
  else selected.set(item_key(item), item);
  return { selected, anchor: index, ...matching };
};

export const select_all = (count, item_at) => {
  const selected = new Map();
  for (let i = 0; i < count; i++) {
    const it = item_at(i);
    if (it) selected.set(item_key(it), it);
  }
  return { selected, anchor: null };
};

// Every input that matches the filters, from their ids (GET /inputs?fields=id): those not loaded are null until they are
export const select_matching = (ids, loaded_by_id, matching) => ({
  selected: new Map(ids.map(id => [id, loaded_by_id.get(id) ?? null])),
  anchor: null,
  matching: { ...matching, count: ids.length },
});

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
