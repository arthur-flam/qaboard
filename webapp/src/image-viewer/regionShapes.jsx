// What a region looks like over a picture: a box, an outline, or a point's marker, that has the same size whatever the zoom.
// Each is drawn twice: a halo, for its line to read on any picture, then its line.
import { memo } from 'react';

import { isDark } from './layers';
import { outlinePath } from './shapes';

export const ACCENT = 'var(--qiv-accent)';
export const lineClass = ({ readOnly, ticked, state = '' }) => `qiv-outline-line ${state} ${readOnly ? 'qiv-outline-readonly' : ''} ${ticked ? 'qiv-outline-ticked' : ''}`;
export const haloClass = (color, state = '') => `qiv-outline-halo ${state} ${isDark(color) ? 'qiv-outline-dark' : ''}`;

// A line without a length, with round ends, is a disc as wide as the line: `vector-effect` keeps it that wide in a picture that's scaled
const dot = (x, y) => `M${x} ${y}l0.001 0`;
export const PointMark = ({ x, y, color = ACCENT, readOnly, ticked, state = '' }) => <g className={`qiv-point ${state} ${readOnly ? 'qiv-point-readonly' : ''} ${ticked ? 'qiv-point-ticked' : ''}`}>
  <path className="qiv-point-halo" d={dot(x, y)} vectorEffect="non-scaling-stroke" />
  <path className="qiv-point-ring" d={dot(x, y)} vectorEffect="non-scaling-stroke" />
  <path className="qiv-point-core" d={dot(x, y)} vectorEffect="non-scaling-stroke" style={{ stroke: color }} />
</g>;

// One region, in the pixels of the picture, in a group that's scaled. `path`: an outline's, `point`: whether it's one. Props without
// objects: it renders again only when it changes
export const Shape = memo(({ x, y, w, h, path, point, color, dark, readOnly, ticked }) => {
  if (point) return <PointMark x={x} y={y} color={color} readOnly={readOnly} ticked={ticked} />;
  const halo = { className: `qiv-outline-halo ${dark ? 'qiv-outline-dark' : ''}`, vectorEffect: 'non-scaling-stroke' };
  const line = { className: lineClass({ readOnly, ticked }), vectorEffect: 'non-scaling-stroke', style: { stroke: color, fill: color } };
  if (path) return <><path {...halo} d={path} /><path {...line} d={path} /></>;
  return <><rect {...halo} x={x} y={y} width={w} height={h} /><rect {...line} x={x} y={y} width={w} height={h} /></>;
});
Shape.displayName = 'Shape';

// The path of an outline, made once for its points: hundreds of them render again when one is selected
const paths = new WeakMap();
export const pathOf = (points, sx = 1, sy = 1) => {
  const known = paths.get(points);
  if (known?.sx === sx && known.sy === sy) return known.path;
  const path = outlinePath(points, { sx, sy });
  paths.set(points, { sx, sy, path });
  return path;
};

// A point has no size: its marker has one, on screen
export const MARK = 14;
// Where an outline's label goes: at its top, that can be far from the corner of its box
const tops = new WeakMap();
export const topOf = points => {
  if (!tops.has(points)) tops.set(points, points.reduce((found, point) => point[1] < found[1] - 1 || (point[1] <= found[1] + 1 && point[0] < found[0]) ? point : found, points[0]));
  return tops.get(points);
};
