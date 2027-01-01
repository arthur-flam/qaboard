// The regions themselves, one next to the other: rows of tiles, maybe in groups. Opening, selecting, and the keyboard: useTileGrid.js
import { useRef } from "react";
import { Button, Classes, Icon } from "@blueprintjs/core";

import { full_path } from "../api";
import { Swatch } from "../facets";
import tiles from "../tiles.module.css";
import { useTileGrid } from "../useTileGrid";
import { useSetColor } from "../pageSets";
import { caption_height, gallery_layout, gallery_rows, header_height, move_in_rows, no_label, row_of } from "./layout";
import { Tile } from "./Tile";
import styles from "./page.module.css";

const GroupHeader = ({ row, group, item, set, onOnly }) => {
  const set_color = useSetColor();
  const name = group === 'label' ? (row.header === no_label ? 'No label' : row.header) : group === 'set' ? set?.name ?? 'A set' : full_path(item.input);
  return <div role="gridcell" className={styles.group}>
    {group === 'set' && !!set && <Swatch color={set_color(set)}/>}
    {group === 'input' && <Icon icon="media" size={14} className={Classes.TEXT_MUTED}/>}
    <strong className={styles.group_name} title={name}>{name}</strong>
    <span className={Classes.TEXT_MUTED}>{row.count.toLocaleString('en')}</span>
    <Button
      size="small" variant="minimal" icon={group === 'input' ? 'maximize' : 'filter'} text={group === 'input' ? 'Open it' : 'Only these'} aria-label={group === 'input' ? `Open it: ${name}` : `Only these: ${name}`}
      onClick={() => onOnly(row, item)}
    />
  </div>;
};

// The rows of useTileGrid.js
const rows_of = (width, { items, count, group, size }) => {
  const layout = gallery_layout(width, size), { columns, row_height } = layout;
  const rows = gallery_rows({ items, count, group, columns });
  const at = (row, name, otherwise) => row ? row.loading ? items.length : row[name] ?? row.first ?? otherwise : otherwise;
  return {
    ...layout, list: rows,
    rows: rows.length,
    height_of: index => rows[index]?.header === undefined ? row_height : header_height,
    row_of: index => row_of(rows, index),
    range_of: (first, last) => [at(rows[first], 'start', 0), at(rows[Math.min(rows.length - 1, last + 2)], 'end', 0)],
    // in groups, only where those loaded are is known
    move: (index, key) => move_in_rows(rows, index, key, group ? items.length : count),
  };
};

// `items`: the annotations loaded, by index, `count`: all those that match. `set_of(annotation)`. `viewed`: the index of the one open over the page: it's in view when people come back.
// `onOnly(row, item)`: a group's button. `is_deleted(annotation)`: since it was listed
export const Gallery = ({ project, items, count, loadMore, set_of, one_set, is_deleted, group, size, whole, selection, onSelectionChange, onSelectRange, onSelectAll, onOpen, onOnly, onHover, viewed = null, busy, grid_ref }) => {
  // like useTileGrid
  "use no memo";
  const { layout: { columns, tile, picture, gap, list }, visible, has_selection, grid_props, tile_props, pick } = useTileGrid({
    count, item_at: index => items[index], layout_of: width => rows_of(width, { items, count, group, size }), loadMore, viewed, selection, onSelectionChange, onSelectRange, onSelectAll, onOpen, grid_ref,
  });
  const leave = useRef(null);
  const set_color = useSetColor();

  const skeleton = key => <div key={key} role="gridcell" aria-busy="true" aria-label="Loading" className={`${tiles.tile} ${styles.tile}`}>
    <div className={`${styles.picture} ${Classes.SKELETON}`} style={{ height: picture }}/>
    <div className={styles.caption} style={{ height: caption_height }}><span className={Classes.SKELETON}>loading</span></div>
  </div>;
  // its tiles have the focus, one at a time
  // oxlint-disable-next-line jsx-a11y/interactive-supports-focus
  return <div {...grid_props} aria-label="Annotations" aria-busy={busy || undefined} className={[styles.gallery, has_selection && tiles.selecting, busy && styles.busy].filter(Boolean).join(' ')}>
    {visible.map(({ index: at, key, top }) => {
      const row = list[at];
      if (!row) return null;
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
            key={annotation.id} {...tile_props(index)} aria-colindex={column + 1}
            project={project} annotation={annotation} set={set} one_set={one_set} color={set ? set_color(set) : undefined} group={group} picture={picture} width={tile} whole={whole}
            selected={selection.selected.has(annotation.id)} deleted={is_deleted(annotation)} pick={event => pick(event, index)}
            onPointerEnter={() => { leave.current = onHover?.(annotation.input); }} onPointerLeave={() => { leave.current?.(); leave.current = null; }}
          />;
        })}
      </div>;
    })}
  </div>;
};
