// The regions themselves, one next to the other: rows of tiles, maybe in groups. Only those on the screen are there, pages load as people scroll.
// A click opens one. Its checkbox, Ctrl or Shift and a click, or Space select: then clicks go on selecting.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { Button, Classes, Icon } from "@blueprintjs/core";

import { set_color } from "../../viewers/images/regionProviders";
import { full_path } from "../api";
import { click_selection, empty_selection, toggle_selection } from "../gridSelection";
import { caption_height, gallery_layout, gallery_rows, header_height, move_in_rows, no_label, row_of } from "./layout";
import { Tile } from "./Tile";
import styles from "./page.module.css";

const GroupHeader = ({ row, group, item, set, onOnly }) => {
  const name = group === 'label' ? (row.header === no_label ? 'No label' : row.header) : group === 'set' ? set?.name ?? 'A set' : full_path(item.input);
  return <div role="gridcell" className={styles.group}>
    {group === 'set' && !!set && <span className={styles.swatch} style={{ background: set_color(set) }}/>}
    {group === 'input' && <Icon icon="media" size={14} className={Classes.TEXT_MUTED}/>}
    <strong className={styles.group_name} title={name}>{name}</strong>
    <span className={Classes.TEXT_MUTED}>{row.count.toLocaleString('en')}</span>
    <Button size="small" variant="minimal" tabIndex={-1} icon={group === 'input' ? 'maximize' : 'filter'} text={group === 'input' ? 'Open it' : 'Only these'} onClick={() => onOnly(row, item)}/>
  </div>;
};

// `items`: the annotations loaded, `count`: all those that match. `set_of(annotation)`. `viewed`: the index of the one open over the page: it's in view when people come back.
// `onOnly(row, item)`: a group's button. `is_deleted(annotation)`: since it was listed
export const Gallery = ({ project, items, count, loadMore, set_of, one_set, is_deleted, group, size, whole, selection, onSelectionChange, onSelectAll, onOpen, onOnly, onHover, viewed = null, busy }) => {
  // TanStack Virtual's API isn't compatible with the React Compiler's memoization
  "use no memo";
  const container = useRef(null);
  const [width, setWidth] = useState(0);
  const [scroll_margin, setScrollMargin] = useState(0);
  const [focused, setFocused] = useState(0);
  // the tile to focus once it's rendered, after a keyboard move
  const pending_focus = useRef(null);
  useLayoutEffect(() => {
    const element = container.current;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // on every render: what's above the gallery can change size
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const top = container.current.getBoundingClientRect().top + window.scrollY;
    if (Math.abs(top - scroll_margin) > 1) setScrollMargin(top);
  });

  const { columns, tile, picture, gap, row_height } = gallery_layout(width, size);
  const rows = gallery_rows({ items, count, group, columns });
  const height_of = index => rows[index]?.header === undefined ? row_height : header_height;
  // oxlint-disable-next-line react/incompatible-library -- the compiler doesn't memoize this component: fine, it renders the rows in view
  const virtualizer = useWindowVirtualizer({ count: rows.length, estimateSize: height_of, overscan: 3, scrollMargin: scroll_margin });
  const visible = virtualizer.getVirtualItems();
  // the heights are computed: other rows, other heights
  const shape = `${group}:${columns}:${row_height}:${rows.length}`;
  useLayoutEffect(() => { virtualizer.measure(); }, [shape, virtualizer]);
  const last = rows[Math.min(rows.length - 1, (visible.at(-1)?.index ?? 0) + 2)];
  const needed = !last ? 0 : last.loading ? items.length : (last.end ?? last.first ?? 0);
  useEffect(() => {
    if (count > 0) loadMore(Math.min(count - 1, needed));
  }, [needed, count, loadMore]);

  const reveal = index => {
    const row = row_of(rows, index);
    if (row >= 0) virtualizer.scrollToIndex(row, { align: 'auto' });
  };
  // people went on to other ones in the viewer: they come back to the last
  const first_viewed = useRef(null);
  useEffect(() => {
    if (viewed === null) { first_viewed.current = null; return; }
    if (first_viewed.current === null) first_viewed.current = viewed;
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

  const item_at = index => items[index];
  const has_selection = selection.selected.size > 0;
  const onClick = (event, index) => {
    setFocused(index);
    if (event.shiftKey || event.ctrlKey || event.metaKey || has_selection) return onSelectionChange(click_selection(selection, index, item_at, { shift: event.shiftKey, toggle: true }));
    onOpen(index);
  };
  const onKeyDown = event => {
    const handled = () => event.preventDefault();
    // also from a tile's checkbox, that has the focus once clicked
    if (event.key === 'Escape' && has_selection) { handled(); event.stopPropagation(); return onSelectionChange(empty_selection); }
    if (event.key.toLowerCase() === 'a' && (event.ctrlKey || event.metaKey)) { handled(); return onSelectAll(); }
    if (event.target.closest?.('input, button')) return;
    const index = focus_index;
    if (event.key === 'Enter') { handled(); return onOpen(index); }
    if (event.key === ' ') { handled(); return onSelectionChange(toggle_selection(selection, index, item_at)); }
    // in groups, only where those loaded are is known
    const next = move_in_rows(rows, index, event.key, group ? items.length : count);
    if (next === null) return;
    handled();
    if (event.shiftKey) {
      const anchored = selection.anchor === null ? { ...selection, anchor: index } : selection;
      onSelectionChange(click_selection(anchored, next, item_at, { shift: true }));
    }
    setFocused(next);
    pending_focus.current = next;
    reveal(next);
  };
  const leave = useRef(null);

  const skeleton = key => <div key={key} role="gridcell" aria-busy="true" aria-label="Loading" className={styles.tile}>
    <div className={`${styles.picture} ${Classes.SKELETON}`} style={{ height: picture }}/>
    <div className={styles.caption} style={{ height: caption_height }}><span className={Classes.SKELETON}>loading</span></div>
  </div>;
  // its tiles have the focus, one at a time
  // oxlint-disable-next-line jsx-a11y/interactive-supports-focus
  return <div
    ref={container} role="grid" aria-label="Annotations" aria-multiselectable="true" aria-rowcount={rows.length} aria-colcount={columns} aria-busy={busy || undefined}
    className={[styles.gallery, has_selection && styles.selecting, busy && styles.busy].filter(Boolean).join(' ')}
    style={{ height: virtualizer.getTotalSize() }} onKeyDown={onKeyDown}
  >
    {visible.map(({ index: at, key, start }) => {
      const row = rows[at];
      if (!row) return null;
      const top = start - scroll_margin;
      if (row.header !== undefined) return <div key={`group-${row.first}`} role="row" aria-rowindex={at + 1} className={styles.row} style={{ top, height: header_height }}>
        <GroupHeader row={row} group={group} item={items[row.first]} set={set_of(items[row.first])} onOnly={onOnly}/>
      </div>;
      const indexes = row.loading ? Array.from({ length: columns }, () => null) : Array.from({ length: row.end - row.start }, (_, i) => row.start + i);
      return <div key={key} role="row" aria-rowindex={at + 1} className={styles.row} style={{ top, display: 'grid', gap, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {indexes.map((index, column) => {
          const annotation = index === null ? null : items[index];
          if (!annotation) return skeleton(`loading-${index ?? column}`);
          const set = set_of(annotation);
          return <Tile
            key={annotation.id} project={project} annotation={annotation} set={set} one_set={one_set} color={set ? set_color(set) : undefined} group={group} picture={picture} width={tile} whole={whole}
            selected={selection.selected.has(annotation.id)} deleted={is_deleted(annotation)} onToggle={event => { setFocused(index); onSelectionChange(click_selection(selection, index, item_at, { shift: event.nativeEvent.shiftKey, toggle: true })); }}
            data-index={index} aria-colindex={column + 1} tabIndex={index === focus_index ? 0 : -1}
            onClick={event => onClick(event, index)} onFocus={() => setFocused(index)}
            onPointerEnter={() => { leave.current = onHover?.(annotation.input); }} onPointerLeave={() => { leave.current?.(); leave.current = null; }}
          />;
        })}
      </div>;
    })}
  </div>;
};

