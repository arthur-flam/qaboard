// What's selected in the grid of a page that lists inputs, members of a collection or annotations (gridSelection.js, useTileGrid.js), the same way on the three:
// - it's of one project, collection or list (`of`): nothing is selected on another one
// - a range (Shift) can go over some that aren't loaded: the server gives them, then the whole range is selected. Never a part of it
// - while the list of the previous filters still shows, "all" would be that one: it waits for the next one. So does a range from the other list: there's none
// - what comes for a list that people left is dropped
import { useEffect, useRef, useState } from "react";
import { Intent } from "@blueprintjs/core";

import { errorMessage } from "../api/http";
import { toaster } from "../toaster";
import { empty_selection, item_key } from "./gridSelection";

// how many more are asked on each side of a range: some were added or deleted before it since it was loaded
const margin = 20;

// Those of a range: between its two ends, wherever they are now, and those that were loaded there. `rows` start at `start` in the list
export const rows_of_range = ({ rows, start, from, to, items }) => {
  const at = index => {
    const known = items[index] ? rows.findIndex(row => item_key(row) === item_key(items[index])) : -1;
    return known >= 0 ? known : index - start;
  };
  return [...rows.slice(Math.max(0, at(from)), at(to) + 1), ...items.slice(from, to + 1).filter(Boolean)];
};

// `of`: what it's a selection of. `list_key`: which list, with its filters. `paged`: usePaged's, `items`: those loaded as the page shows them.
// `noun`: "input". `max`: the most at once. `can_take(item)`. `is_ready`: the list and its count are known.
// `loadAll()`: every one that matches, {ids, problem}, when it's not by asking for their pages. `settle(selection)`: what the page adds to it
export const useGridSelection = ({ of, list_key, paged, items = paged.items, noun, max = Infinity, can_take = () => true, is_ready = true, loadAll, settle = next => next }) => {
  const { count, isPlaceholderData, fetchRows } = paged;
  const [selection, setSelection] = useState(empty_selection);
  // how many are being asked for
  const [selecting, setSelecting] = useState(0);
  const [seen, setSeen] = useState({ of, list_key });
  if (seen.of !== of || seen.list_key !== list_key) {
    setSeen({ of, list_key });
    setSelecting(0);
    setSelection(seen.of === of ? { ...selection, anchor: null } : empty_selection);
  }
  // the last one asked for: an answer to another is dropped
  const asked = useRef(null);
  useEffect(() => () => { asked.current = null; }, [of, list_key]);
  const stop = () => {
    asked.current = null;
    setSelecting(0);
  };
  const ask = async (number, load, then) => {
    const mine = {};
    asked.current = mine;
    setSelecting(number);
    try {
      const answer = await load();
      if (asked.current === mine) then(answer);
    } catch (error) {
      if (asked.current === mine) toaster.show({ message: `Could not select them: ${errorMessage(error)}`, intent: Intent.DANGER, icon: 'error' });
    }
    if (asked.current === mine) stop();
  };
  const warn = message => toaster.show({ message, intent: Intent.WARNING, icon: 'select', timeout: 6000 });
  const change = next => setSelection(before => settle(typeof next === 'function' ? next(before) : next));

  const entries = rows => rows.filter(row => row && can_take(row)).map(row => [item_key(row), row]);
  const add = (rows, anchor) => {
    const more = entries(rows);
    if (new Set([...selection.selected.keys(), ...more.map(([key]) => key)]).size > max) return warn(`At most ${max.toLocaleString('en')} ${noun}s can be selected at once.`);
    return change(before => ({ ...before, selected: new Map([...before.selected, ...more]), anchor }));
  };
  // all those from the index `anchor`, which the next range starts from too, to `index`
  const selectRange = (anchor, index) => {
    const from = Math.min(anchor, index), to = Math.max(anchor, index), number = to - from + 1;
    if (number > max) return warn(`These are ${number.toLocaleString('en')} ${noun}s: at most ${max.toLocaleString('en')} can be selected at once.`);
    const there = items.slice(from, to + 1);
    if (there.length === number && there.every(Boolean)) return add(there, anchor);
    if (isPlaceholderData) return undefined;
    const start = Math.max(0, from - margin);
    return ask(number, () => fetchRows(start, Math.min(count - 1, to + margin)), rows => add(rows_of_range({ rows, start, from, to, items }), anchor));
  };
  const selectable = Math.min(count, max);
  const selectAll = () => {
    if (!is_ready || isPlaceholderData || count === 0 || selecting > 0) return undefined;
    const there = items.slice(0, selectable);
    const take = rows => change({ selected: new Map(entries(rows)), anchor: null });
    if (there.length === selectable && there.every(Boolean)) return take(there);
    if (!loadAll) return ask(selectable, () => fetchRows(0, selectable - 1), take);
    const known = new Map(entries(items));
    return ask(selectable, loadAll, ({ ids, problem, ...more }) => problem ? warn(problem) : change({ selected: new Map(ids.map(id => [id, known.get(id) ?? null])), anchor: null, ...more }));
  };
  return {
    selection, change, selectAll, selecting, selectable,
    clear: () => { stop(); setSelection(empty_selection); },
    // what comes after "3 inputs selected"
    more_words: selecting > 0 ? `, selecting ${selecting.toLocaleString('en')}…` : '',
    grid: {
      selection, onSelectAll: selectAll, onSelectRange: selectRange,
      // none: nor what was being asked for
      onSelectionChange: next => { if (next.selected.size === 0) stop(); change(next); },
    },
  };
};
