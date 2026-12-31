// What a region is, besides a box: an outline (`type: 'polygon'`, points: [[x, y], ...]) or a point (`type: 'point'`, x, y). Their geometry,
// without React or the DOM. A region without a type is a box, { x, y, w, h }.
//
// An outline also has x, y, w, h: its bounds, in whole pixels, that every code that only knows boxes uses (zoom, crops, labels). A point has
// no size: where one is needed, it's 0. The points are in the pixels of the region's image, to 1/100th.

export const MAX_POINTS = 1000;
export const LEAST_POINTS = 3;

export const isPoint = region => region?.type === 'point';
export const isOutline = region => region?.type === 'polygon' && Array.isArray(region.points);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const round2 = value => Math.round(value * 100) / 100;
const place = (x, y, bounds) => [
  round2(bounds?.width > 0 ? clamp(x, 0, bounds.width) : x),
  round2(bounds?.height > 0 ? clamp(y, 0, bounds.height) : y),
];

const extent = points => {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x, y] of points) {
    if (x < left) left = x;
    if (x > right) right = x;
    if (y < top) top = y;
    if (y > bottom) bottom = y;
  }
  return { left, top, right, bottom };
};
// The box around points, in whole pixels, at least 1x1, inside the image ({ width, height }) when it's known. Like the server does
export const boundsOf = (points, size) => {
  if (!points?.length) return null;
  const { left, top, right, bottom } = extent(points);
  let x = Math.floor(left), y = Math.floor(top);
  if (size?.width > 0) x = clamp(x, 0, size.width - 1);
  if (size?.height > 0) y = clamp(y, 0, size.height - 1);
  return { x, y, w: Math.max(1, Math.ceil(right) - x), h: Math.max(1, Math.ceil(bottom) - y) };
};
// An outline from its points, inside the image
export const outlineOf = (points, bounds) => {
  const inside = points.map(([x, y]) => place(x, y, bounds));
  return { type: 'polygon', points: inside, ...boundsOf(inside, bounds) };
};
export const pointOf = ({ x, y }, bounds) => {
  const [px, py] = place(x, y, bounds);
  return { type: 'point', x: px, y: py };
};

// As a box: a point's has no size. null: nowhere on the picture (e.g. some time of a video)
export const boxOf = region => isPoint(region)
  ? { x: region.x, y: region.y, w: 0, h: 0 }
  : isOutline(region) && ![region.x, region.y, region.w, region.h].every(Number.isFinite) ? boundsOf(region.points) : region;
export const isPlaced = region => {
  if (isPoint(region)) return Number.isFinite(region.x) && Number.isFinite(region.y);
  // (an outline without its points, too many to come with it, shows as its bounds)
  if (isOutline(region)) return region.points.length >= LEAST_POINTS;
  return [region?.x, region?.y, region?.w, region?.h].every(Number.isFinite);
};

// Only what says where it is
export const shapeOf = region => isPoint(region) ? { type: 'point', x: region.x, y: region.y }
  : isOutline(region) ? { type: 'polygon', points: region.points, ...boxOf({ type: 'polygon', points: region.points }) }
  : { x: region.x, y: region.y, w: region.w, h: region.h };

const samePoints = (a, b) => a === b || (a.length === b.length && a.every(([x, y], i) => x === b[i][0] && y === b[i][1]));
export const sameShape = (a, b) => {
  if (!a || !b) return false;
  if (isOutline(a) || isOutline(b)) return isOutline(a) && isOutline(b) && samePoints(a.points, b.points);
  if (isPoint(a) || isPoint(b)) return isPoint(a) && isPoint(b) && a.x === b.x && a.y === b.y;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
};

// Moved by (dx, dy) pixels, inside the image, keeping its shape
export const moveShape = (region, dx, dy, bounds) => {
  if (isPoint(region)) return pointOf({ x: region.x + dx, y: region.y + dy }, bounds);
  const { left, top, right, bottom } = extent(region.points);
  // whole inside, else from the start, and cut
  const within = (delta, lo, hi, max) => !(max > 0) ? delta : hi - lo <= max ? clamp(delta, -lo, max - hi) : -lo;
  const sx = within(dx, left, right, bounds?.width), sy = within(dy, top, bottom, bounds?.height);
  return outlineOf(region.points.map(([x, y]) => [x + sx, y + sy]), bounds);
};

// --- An outline's corners ---
export const moveCorner = (points, index, { x, y }, bounds) => outlineOf(points.map((point, i) => i === index ? [x, y] : point), bounds);
// after the corner `index`
export const addCorner = (points, index, { x, y }, bounds) => outlineOf([...points.slice(0, index + 1), [x, y], ...points.slice(index + 1)], bounds);
// null: three are needed
export const removeCorner = (points, index, bounds) => points.length <= LEAST_POINTS ? null : outlineOf(points.filter((_, i) => i !== index), bounds);

// --- What's at a point ---
// Whether (x, y) is inside, by the even-odd rule: it's how outlines that cross themselves are filled
export const isInside = (points, x, y) => {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i], [xj, yj] = points[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const distanceToSegment = (x, y, [ax, ay], [bx, by]) => {
  const dx = bx - ax, dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / length, 0, 1) : 0;
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
};
export const distanceToOutline = (points, x, y, closed = true) => {
  let least = Infinity;
  for (let i = closed ? 0 : 1; i < points.length; i++) least = Math.min(least, distanceToSegment(x, y, points[(i + points.length - 1) % points.length], points[i]));
  return least;
};
export const areaOf = points => {
  let twice = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) twice += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  return Math.abs(twice) / 2;
};

// The part of an outline inside a rectangle, moved by its corner, e.g. on a crop of the image: [[x, y], ...], empty when it's outside.
// (Sutherland and Hodgman: an outline cut in two parts keeps a line between them, along the edge)
export const clipOutline = (points, { x, y, w, h }) => {
  const cut = (list, isIn, meet) => list.flatMap((point, i) => {
    const before = list[(i + list.length - 1) % list.length];
    const crossing = isIn(point) !== isIn(before) ? [meet(before, point)] : [];
    return isIn(point) ? [...crossing, point] : crossing;
  });
  const at_x = value => ([ax, ay], [bx, by]) => [value, ay + (by - ay) * (value - ax) / (bx - ax)];
  const at_y = value => ([ax, ay], [bx, by]) => [ax + (bx - ax) * (value - ay) / (by - ay), value];
  let left = cut(points, point => point[0] >= x, at_x(x));
  left = cut(left, point => point[0] <= x + w, at_x(x + w));
  left = cut(left, point => point[1] >= y, at_y(y));
  left = cut(left, point => point[1] <= y + h, at_y(y + h));
  return left.length < LEAST_POINTS ? [] : left.map(([px, py]) => [round2(px - x), round2(py - y)]);
};

// --- Drawing ---
// Fewer points for the same line, none further than `tolerance` from it (Ramer, Douglas and Peucker). The ends stay
export const simplify = (points, tolerance) => {
  if (points.length <= 2) return points;
  const kept = new Uint8Array(points.length);
  kept[0] = kept[points.length - 1] = 1;
  const parts = [[0, points.length - 1]];
  while (parts.length) {
    const [start, end] = parts.pop();
    let furthest = 0, at = -1;
    for (let i = start + 1; i < end; i++) {
      const distance = distanceToSegment(points[i][0], points[i][1], points[start], points[end]);
      if (distance > furthest) [furthest, at] = [distance, i];
    }
    if (at === -1 || furthest <= tolerance) continue;
    kept[at] = 1;
    parts.push([start, at], [at, end]);
  }
  return points.filter((_, i) => kept[i]);
};
// ...at most MAX_POINTS
export const simplifyToFit = (points, tolerance, most = MAX_POINTS) => {
  let found = simplify(points, tolerance);
  for (let t = Math.max(tolerance, 1e-3) * 1.5; found.length > most; t *= 1.5) found = simplify(points, t);
  return found;
};
// Points all on a line, give or take half a pixel, surround nothing
const isLine = points => {
  const [x, y] = points[0];
  const far = points.reduce((found, point) => Math.hypot(point[0] - x, point[1] - y) > Math.hypot(found[0] - x, found[1] - y) ? point : found, points[0]);
  return points.every(([px, py]) => distanceToSegment(px, py, points[0], far) < 0.5);
};
// What people drew, as an outline: once each point that repeats the one before it is gone. null when it surrounds nothing
export const closedOutline = (points, bounds) => {
  const inside = points.map(([x, y]) => place(x, y, bounds));
  const distinct = inside.filter(([x, y], i) => i === 0 || x !== inside[i - 1][0] || y !== inside[i - 1][1]);
  while (distinct.length > 1 && distinct.at(-1)[0] === distinct[0][0] && distinct.at(-1)[1] === distinct[0][1]) distinct.pop();
  if (distinct.length < LEAST_POINTS || isLine(distinct)) return null;
  return { type: 'polygon', points: distinct, ...boundsOf(distinct, bounds) };
};

// --- In words and on screen ---
// "M1 2L3 4Z", the `d` of an SVG path. sx, sy: how much larger it's drawn, origin: from where
export const outlinePath = (points, { sx = 1, sy = 1, left = 0, top = 0, closed = true } = {}) =>
  `${points.map(([x, y], i) => `${i ? 'L' : 'M'}${round2(left + x * sx)} ${round2(top + y * sy)}`).join('')}${closed ? 'Z' : ''}`;
// "Outline, 7 points", "Point", "Box"
export const typeName = region => isPoint(region) ? 'Point' : isOutline(region) ? `Outline, ${region.points.length} points` : 'Box';
