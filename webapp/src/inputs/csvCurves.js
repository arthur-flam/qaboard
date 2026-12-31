// The columns of a CSV over its lines, as curves (TableCurves.jsx): which ones, and where each row is in the text. The CSV viewer's rules (viewers/csv/)
// but the axis: it's the lines, what people annotate. Time is read under the pointer.
import { axis_column, curve_columns, opens_on, plan_plots, thin } from "../viewers/csv/curves";
import { read_table } from "../viewers/csv/parse";

const CR = 13, LF = 10;
// The line of each row, from 1: comments, empty lines and cells of several lines are in between
export const row_lines = (text, starts) => {
  const lines = new Uint32Array(starts.length);
  let line = 1, i = 0;
  for (let r = 0; r < starts.length; r++) {
    for (; i < starts[r]; i++) {
      const code = text.charCodeAt(i);
      if (code === CR || (code === LF && text.charCodeAt(i - 1) !== CR)) line++;
    }
    lines[r] = line;
  }
  return lines;
};

const min_rows = 3;
const max_columns = 12;
// => null when nothing in it is a signal, else {plots: [{unit, range, curves: [{name, x: lines, y}]}], lines: of each row, others: columns left out,
// time: the index of the column that says when, or -1, by_default: whether it's a log of signals, not a list of things}.
// `header`: the file's first line, when `text` is a later part of it
export const read_curves = async (text, { name, header, signal } = {}) => {
  let table;
  try {
    table = await read_table(header ? `${header}\n${text}` : text, { path: name, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    // not a table: only its text shows
    return null;
  }
  const names = curve_columns(table);
  if (table.length < min_rows || names.length === 0) return null;
  const lines = row_lines(header ? `${header}\n${text}` : text, table.starts);
  // before the first line, without names: the line borrowed for them is a row
  if (header) for (let r = 0; r < lines.length; r++) lines[r] -= 1;
  const plots = plan_plots([table], names.slice(0, max_columns), { log: false }).map(({ names: together, unit, range }) => ({
    unit, range, curves: together.map(column => ({ name: column, ...thin(lines, table.columns.find(c => c.name === column).values) })),
  }));
  return { table, plots, lines, others: names.length - Math.min(names.length, max_columns), time: axis_column(table), by_default: opens_on(table) === 'curves' };
};

// The row of a line, or the last one before it
export const row_at = (lines, line) => {
  let low = 0, high = lines.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (lines[middle] <= line) low = middle;
    else high = middle - 1;
  }
  return low;
};

// An SVG path in a box `count` wide and 100 high, whose top is the highest value. A missing value is a gap
export const path_of = ({ x, y }, { min, max }) => {
  const height = value => max > min ? Math.round((1 - (value - min) / (max - min)) * 10000) / 100 : 50;
  let path = '', up = true;
  for (let i = 0; i < x.length; i++) {
    if (y[i] === null) { up = true; continue; }
    path += `${up ? 'M' : 'L'}${x[i] - 0.5} ${height(y[i])}`;
    up = false;
  }
  return path;
};
