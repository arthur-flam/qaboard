// The rows of the gallery (Gallery.jsx): tiles by `columns`, and the headers of the groups. Annotations come by pages, those of a group one after the other.
import { ref_of } from "./browse";

export const no_label = '';
// What the gallery groups them by
export const group_key = (annotation, group) => group === 'label' ? annotation.labels[0] ?? no_label
  : group === 'set' ? String(annotation.group)
  : group === 'input' ? ref_of(annotation.input)
  : null;

const gap = 12;
const widths = { s: 160, m: 220, l: 340 };
export const caption_height = 62;
// {columns, tile: the width of a tile, picture: the height of its picture, row_height}
export const gallery_layout = (width, size = 'm') => {
  const least = widths[size] ?? widths.m;
  const columns = Math.max(1, Math.floor((width + gap) / (least + gap)));
  const tile = Math.max(1, (width - gap * (columns - 1)) / columns);
  const picture = Math.round(tile * 0.75);
  return { columns, tile, picture, gap, row_height: picture + caption_height + gap };
};
export const header_height = 44;

// [{start, end}: tiles, their indexes] and [{header, count, first}]. Without groups, `count` tiles: those that aren't loaded yet have their place. With
// groups, where the next ones go isn't known: `loading` rows end the list
export const gallery_rows = ({ items, count, group, columns }) => {
  const rows = [];
  const tiles = (from, to) => { for (let start = from; start < to; start += columns) rows.push({ start, end: Math.min(to, start + columns) }); };
  if (!group) {
    tiles(0, count);
    return rows;
  }
  let from = 0;
  for (let i = 1; i <= items.length; i++) {
    const key = group_key(items[from], group);
    if (i < items.length && group_key(items[i], group) === key) continue;
    rows.push({ header: key, count: items[from].group_count ?? i - from, first: from });
    tiles(from, i);
    from = i;
  }
  if (items.length < count) rows.push({ loading: true }, { loading: true });
  return rows;
};

export const row_of = (rows, index) => rows.findIndex(row => row.start <= index && index < row.end);

// Where a key moves the focus, or null: up and down stay in their column, over the headers
export const move_in_rows = (rows, index, key, count) => {
  if (count === 0) return null;
  const within = i => Math.min(Math.max(0, i), count - 1);
  if (key === 'ArrowLeft') return within(index - 1);
  if (key === 'ArrowRight') return within(index + 1);
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -4, PageDown: 4 }[key];
  if (!steps) return null;
  const with_tiles = rows.filter(row => row.start !== undefined);
  const current = row_of(with_tiles, index);
  if (current < 0) return within(index);
  const target = with_tiles[Math.min(Math.max(0, current + steps), with_tiles.length - 1)];
  return Math.min(target.start + index - with_tiles[current].start, target.end - 1);
};
