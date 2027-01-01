// What the grids of inputs (InputGrid.jsx) and of annotations (annotationsPage/Gallery.jsx) have in common: only the rows near the screen are rendered (TanStack
// Virtual), pages load as people scroll, and how tiles are opened and selected:
// - a click opens, also when others are selected. The checkbox selects (gridSelection.js), as Ctrl or Shift and a click
// - the arrows move, Enter opens, Space selects, Shift and the arrows select those on the way, Ctrl+A all, Esc none
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";

import { empty_selection, pick_in_selection } from "./gridSelection";

// rows rendered out of the screen, on each side: the list loads those below before people get there
const overscan = 4;

// `count`: how many items, some may not be loaded yet, `item_at(index)`: one, undefined until it is.
// `layout_of(width)`: {columns, rows: how many, height_of(row), row_of(index), range_of(first row, last row) => [first index, last], move(index, key) => index or null}
// `loadMore(last, first)`: those in view and a few more. `viewed`: the index of the one open over the page. `grid_ref`: for focus_grid.
// `onSelectionChange(selection)`, `onSelectRange(from, to)` (with Shift), `onSelectAll()`: useGridSelection.js `grid`. Without them, they only open
export const useTileGrid = ({ count, item_at, layout_of, loadMore, viewed, selection, onSelectionChange, onSelectRange, onSelectAll, onOpen, grid_ref }) => {
  // TanStack Virtual's API isn't compatible with the React Compiler's memoization
  "use no memo";
  const own_ref = useRef(null), container = grid_ref ?? own_ref;
  const [width, setWidth] = useState(0);
  const [scroll_margin, setScrollMargin] = useState(0);
  const [focused, setFocused] = useState(0);
  // the tile to focus once it's rendered, after a keyboard move
  const pending_focus = useRef(null);
  useLayoutEffect(() => {
    const element = container.current;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [container]);
  // on every render: what's above the grid can change size
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const top = container.current.getBoundingClientRect().top + window.scrollY;
    if (Math.abs(top - scroll_margin) > 1) setScrollMargin(top);
  });

  const layout = layout_of(width);
  const { columns, rows, height_of, row_of, range_of, move } = layout;
  // oxlint-disable-next-line react/incompatible-library -- the compiler doesn't memoize this hook: fine, it's for the rows in view
  const virtualizer = useWindowVirtualizer({ count: rows, estimateSize: height_of, overscan, scrollMargin: scroll_margin });
  const visible = virtualizer.getVirtualItems();
  // the heights are computed: other rows, other heights
  const shape = `${columns}:${rows}:${rows > 0 ? `${height_of(0)}:${height_of(rows - 1)}` : ''}`;
  useLayoutEffect(() => { virtualizer.measure(); }, [shape, virtualizer]);
  const [first, last] = range_of(visible[0]?.index ?? 0, visible.at(-1)?.index ?? 0);
  useEffect(() => {
    if (loadMore && count > 0) loadMore(Math.min(count - 1, last), Math.min(count - 1, first));
  }, [first, last, count, loadMore]);

  const reveal = index => {
    const row = row_of(index);
    if (row >= 0) virtualizer.scrollToIndex(row, { align: 'auto' });
  };
  // people went on to other ones in the viewer: they come back to the last, whose tile takes the focus (InputViewer.jsx)
  const first_viewed = useRef(null);
  useEffect(() => {
    if (viewed === null) { first_viewed.current = null; return; }
    first_viewed.current ??= viewed;
    if (viewed === first_viewed.current) return;
    setFocused(viewed);
    reveal(viewed);
    // oxlint-disable-next-line react/exhaustive-deps -- when they go to another one
  }, [viewed]);

  const focus_index = Math.min(focused, Math.max(0, count - 1));
  useEffect(() => {
    if (pending_focus.current === null) return;
    const element = container.current?.querySelector(`[data-index="${pending_focus.current}"]`);
    if (!element) return;
    element.focus();
    pending_focus.current = null;
  });

  const selectable = !!onSelectionChange, has_selection = selection.selected.size > 0;
  // the checkbox's change, or the tile's click
  const pick = (event, index) => {
    setFocused(index);
    if ((event.nativeEvent ?? event).shiftKey && selection.anchor !== null) return onSelectRange(selection.anchor, index);
    return onSelectionChange(pick_in_selection(selection, index, item_at));
  };
  const onKeyDown = event => {
    const handled = () => event.preventDefault();
    if (selectable && event.key === 'Escape' && has_selection) { handled(); event.stopPropagation(); return onSelectionChange(empty_selection); }
    if (selectable && event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) { handled(); return onSelectAll(); }
    // a tile's checkbox has the focus once clicked: only Space is for it. Buttons have their own keys
    if (event.target.closest?.('button, audio') || (event.key === ' ' && event.target.closest?.('input'))) return undefined;
    if (event.key === 'Enter') { handled(); return onOpen?.(focus_index); }
    if (selectable && event.key === ' ') { handled(); return onSelectionChange(pick_in_selection(selection, focus_index, item_at)); }
    const next = move(focus_index, event.key);
    if (next === null) return undefined;
    handled();
    if (selectable && event.shiftKey) onSelectRange(focus_index, next);
    setFocused(next);
    pending_focus.current = next;
    reveal(next);
    return undefined;
  };

  return {
    layout,
    has_selection,
    pick,
    visible: visible.map(({ index, key, start }) => ({ index, key, top: start - scroll_margin })),
    grid_props: { ref: container, role: 'grid', 'aria-multiselectable': selectable || undefined, 'aria-rowcount': rows, 'aria-colcount': columns, style: { height: virtualizer.getTotalSize() }, onKeyDown },
    tile_props: index => ({
      'data-index': index,
      tabIndex: index === focus_index ? 0 : -1,
      onFocus: () => setFocused(index),
      onClick: event => {
        if (selectable && (event.shiftKey || event.ctrlKey || event.metaKey)) return pick(event, index);
        setFocused(index);
        return onOpen?.(index);
      },
    }),
  };
};

// Back to the tiles, when what had the focus is gone: the bar of those selected
// `first`: to the first one, when they're other tiles than before
export const focus_grid = (grid_ref, { first } = {}) => requestAnimationFrame(() => {
  const tiles = [...grid_ref.current?.querySelectorAll('[data-index]') ?? []];
  ((!first && tiles.find(tile => tile.tabIndex === 0)) || tiles[0])?.focus({ preventScroll: true });
});
