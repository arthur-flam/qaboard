// How curves (vectors and matrices an automated tuning changes as a whole) are drawn, and said in a few words where there is no room
// to draw them. Pure functions, for CurvePlot.jsx, the form and the report.
import { is_number } from '../../utils/types';
import { g } from './python_text';

/** At most `max` of its entries, evenly, the first and the last included: [[index, value]]. Tables of 4096 numbers are drawn 300 px wide. */
export const downsample = (values, max = 256) => {
  if (values.length <= max) return values.map((v, i) => [i, v]);
  return Array.from({ length: max }, (_, i) => {
    const at = Math.round(i * (values.length - 1) / (max - 1));
    return [at, values[at]];
  });
};

export const is_matrix = value => Array.isArray(value) && Array.isArray(value[0]);
export const is_numbers = value => Array.isArray(value) && value.length > 0 && value.flat().every(is_number);

/** [lowest, highest] of several curves. (no Math.min(...values): tables can be long) */
export const extent_of = curves => {
  let low = Infinity, high = -Infinity;
  for (const curve of curves)
    for (const v of is_matrix(curve) ? curve.flat() : curve ?? []) {
      if (v < low) low = v;
      if (v > high) high = v;
    }
  return low > high ? [0, 1] : low === high ? [low - (Math.abs(low) || 1) / 2, high + (Math.abs(high) || 1) / 2] : [low, high];
};

/** A line of an SVG `width` by `height`, for values within [low, high] */
export const path_of = (values, [low, high], width, height, max) => downsample(values, max)
  .map(([at, v], i) => `${i ? 'L' : 'M'}${(values.length > 1 ? at / (values.length - 1) * width : 0).toFixed(1)},${(height - (v - low) / (high - low) * height).toFixed(1)}`).join('');

/** Between two curves */
export const area_of = (lows, highs, extent, width, height) => {
  const back = downsample(lows).reverse().map(([at, v]) => `L${(at / (lows.length - 1) * width).toFixed(1)},${(height - (v - extent[0]) / (extent[1] - extent[0]) * height).toFixed(1)}`).join('');
  return `${path_of(highs, extent, width, height)}${back}Z`;
};

/** A matrix small enough to draw: at most `max` rows and columns */
export const coarse = (matrix, max = 32) => downsample(matrix, max).map(([, row]) => downsample(row, max).map(([, v]) => v));

/**
 * How far a curve is from the current one, on average: 0.032 is 3.2% higher. null when it can't be said as a share (all zeros...).
 * One number per curve, where they are compared with each other or listed.
 */
export const mean_change = (value, current) => {
  if (!Array.isArray(value)) return null;
  const known = changes.get(value);
  if (known && known.current === current) return known.change;
  const change = compute_change(value, current);
  changes.set(value, { current, change });
  return change;
};
// (tables, plots and tooltips ask for each evaluation's)
const changes = new WeakMap();
const compute_change = (value, current) => {
  const a = value.flat(), b = current?.flat?.();
  if (!b || a.length !== b.length || !a.every(is_number) || !b.every(is_number)) return null;
  const size = b.reduce((n, v) => n + Math.abs(v), 0);
  return size ? a.reduce((n, v, i) => n + v - b[i], 0) / size : null;
};

/** "[0, 12, 31, … 1023] (33 values)", "3×3 matrix [[1.5, …]]": an array where there is no room for all of it */
export const array_text = (value, max = 4) => {
  if (!Array.isArray(value)) return String(value);
  if (is_matrix(value)) return `${value.length}×${value[0].length} matrix`;
  const item = v => is_number(v) ? g(v) : JSON.stringify(v);
  if (value.length <= max + 1) return `[${value.map(item).join(', ')}]`;
  return `[${value.slice(0, max - 1).map(item).join(', ')}, … ${item(value.at(-1))}] (${value.length} values)`;
};

/**
 * The numbers people paste: JSON, or separated by commas, spaces or new lines; a line per row of a matrix. null when they aren't numbers.
 */
export const read_numbers = text => {
  const trimmed = (text ?? '').trim();
  if (!trimmed) return null;
  try {
    const value = JSON.parse(trimmed.startsWith('[') ? trimmed.replace(/,\s*\]/g, ']') : 'null');
    if (is_numbers(value)) return value;
  } catch { /* not JSON */ }
  const rows = trimmed.replace(/[[\](){}]/g, ' ').split(/\n/).map(line => line.split(/[\s,;]+/).filter(Boolean).map(Number)).filter(row => row.length);
  if (!rows.length || !rows.flat().every(Number.isFinite)) return null;
  const grid = rows.length > 1 && rows[0].length > 1 && rows.every(row => row.length === rows[0].length);
  return grid ? rows : rows.flat();
};
