import { describe, expect, it } from 'vitest';

import {
  addCorner, areaOf, boundsOf, boxOf, clipOutline, closedOutline, distanceToOutline, isInside, isPlaced, moveCorner, moveShape, outlineOf, outlinePath, removeCorner, sameShape, shapeOf, simplify,
} from '../shapes';
import { centeredShape, copyShape, cornerLayout, describeShape, nudgeShape, regionsAt, sayRegion, splitEdge } from '../regionEditing';
import { finishOutline, isClosing, moveOutline, outlineSoFar, pressOutline, releaseOutline, startOutline, takeBack } from '../outlineDrawing';
import { regionToViewport, uniqueRegions } from '../regions';

const size = { width: 100, height: 100 };
const square = [[10, 10], [30, 10], [30, 30], [10, 30]];
// an L: what's in its bounds isn't all in it
const corner = [[0, 0], [60, 0], [60, 10], [10, 10], [10, 60], [0, 60]];
const outline = (points, more) => ({ id: 1, ...outlineOf(points, size), ...more });
const point = (x, y, more) => ({ id: 2, type: 'point', x, y, ...more });

describe('outlines and points', () => {
  it('the bounds of an outline are whole pixels, like the server\'s', () => {
    expect(boundsOf([[1.5, 2.2], [10.1, 3], [4, 9.7]], size)).toEqual({ x: 1, y: 2, w: 10, h: 8 });
    // along the right edge: still inside
    expect(boundsOf([[100, 2], [100, 9], [100, 5]], size)).toEqual({ x: 99, y: 2, w: 1, h: 7 });
  });

  it('moves inside the image, whole', () => {
    expect(moveShape(outline(square), 90, 5, size).points).toEqual([[80, 15], [100, 15], [100, 35], [80, 35]]);
    expect(moveShape(point(5, 5), -20, 1, size)).toEqual({ type: 'point', x: 0, y: 6 });
    // larger than the image, e.g. pasted on a smaller one: from its start, and cut
    expect(moveShape(outline([[10, 10], [30, 40], [90, 10]]), 5, 0, { width: 50, height: 100 }).points).toEqual([[0, 10], [20, 40], [50, 10]]);
  });

  it('corners: moved, added, removed, never less than 3', () => {
    expect(moveCorner(square, 2, { x: 50, y: 500 }, size)).toMatchObject({ points: [[10, 10], [30, 10], [50, 100], [10, 30]], w: 40, h: 90 });
    expect(addCorner(square, 0, { x: 20, y: 5 }, size).points).toHaveLength(5);
    expect(splitEdge(square, 3, size).points.at(-1)).toEqual([10, 20]);
    expect(removeCorner(square, 0, size).points).toEqual([[30, 10], [30, 30], [10, 30]]);
    expect(removeCorner(square.slice(1), 0, size)).toBe(null);
  });

  it.each([[1, 1], [2, 4]])('an outline is hit by its shape, a point around it: shown %d times wider, %d times higher', (sx, sy) => {
    expect(isInside(corner, 5, 50)).toBe(true);
    expect(isInside(corner, 40, 40)).toBe(false);
    expect(distanceToOutline(corner, 40, 14)).toBe(4);
    // the side that closes it too
    expect(distanceToOutline(corner, -4, 30)).toBe(4);
    const regions = [outline(corner, { id: 'l' }), { id: 'box', x: 0, y: 0, w: 100, h: 100 }, point(5, 5, { id: 'p' })];
    // right and down: pixels of the screen from there
    const at = (x, y, right = 0, down = 0) => regionsAt(regions.map(region => ({ ...region, imageWidth: 100, imageHeight: 100 })), { x: x * sx + right, y: y * sy + down }, { width: 100 * sx, height: 100 * sy }, 8)
      .map(i => regions[i].id);
    expect(at(40, 40)).toEqual(['box']);
    expect(at(5, 40)).toEqual(['l', 'box']);
    // the point first, whatever is under it
    expect(at(5, 5, 4, 3)).toEqual(['p', 'l', 'box']);
    // just outside the line, then further
    expect(at(10, 40, 2)).toEqual(['l', 'box']);
    expect(at(10, 40, 4)).toEqual(['box']);
  });

  it('an outline without its points shows as its box, one without a place not at all', () => {
    const long = { type: 'polygon', x: 1, y: 2, w: 3, h: 4 };
    expect(isPlaced(long)).toBe(true);
    expect(boxOf(long)).toMatchObject({ x: 1, y: 2, w: 3, h: 4 });
    expect(isPlaced({ start: 1, end: 2 })).toBe(false);
    expect(isPlaced(point(1, 1))).toBe(true);
  });

  it('the same shape', () => {
    expect(sameShape(outline(square), outline(square.map(p => [...p])))).toBe(true);
    expect(sameShape(outline(square), { x: 10, y: 10, w: 20, h: 20 })).toBe(false);
    expect(sameShape(point(1, 2), point(1, 2))).toBe(true);
    expect(shapeOf(point(1, 2, { label: 'eye' }))).toEqual({ type: 'point', x: 1, y: 2 });
  });

  it('what closing keeps: not twice the same corner, not a line', () => {
    expect(closedOutline([square[0], ...square, square[0]], size).points).toEqual(square);
    expect(closedOutline([[0, 5], [10, 5], [30, 5]], size)).toBe(null);
    // a figure of eight surrounds something
    expect(closedOutline([[0, 0], [10, 10], [10, 0], [0, 10]], size)).not.toBe(null);
    // whichever way it's drawn
    expect([areaOf(square), areaOf(square.toReversed())]).toEqual([400, 400]);
  });

  it('simplified, a straight line keeps its ends', () => {
    expect(simplify(Array.from({ length: 50 }, (_, i) => [i, i % 2 ? 0.3 : 0]), 1)).toEqual([[0, 0], [49, 0.3]]);
  });

  it('clipped to a crop, in its pixels', () => {
    expect(clipOutline(square, { x: 20, y: 0, w: 50, h: 50 })).toEqual(expect.arrayContaining([[0, 10], [10, 10], [10, 30], [0, 30]]));
    expect(clipOutline(square, { x: 50, y: 50, w: 10, h: 10 })).toEqual([]);
  });

  it('the arrows move all of it, or the corner picked; Alt resizes boxes only', () => {
    expect(nudgeShape(outline(square), 'ArrowRight', { shift: true }, size).points[0]).toEqual([20, 10]);
    expect(nudgeShape(outline(square), 'ArrowUp', { corner: 1 }, size).points).toEqual([[10, 10], [30, 9], [30, 30], [10, 30]]);
    expect(nudgeShape(outline(square), 'ArrowUp', { resizes: true }, size)).toBe(null);
    expect(nudgeShape(point(3, 3), 'ArrowLeft', {}, size)).toEqual({ type: 'point', x: 2, y: 3 });
    expect(nudgeShape({ x: 1, y: 1, w: 5, h: 5 }, 'ArrowRight', { resizes: true }, size)).toEqual({ x: 1, y: 1, w: 6, h: 5 });
  });

  it('copied next to it, drawn without a pointer', () => {
    expect(copyShape(outline(square), 5, size).points[0]).toEqual([15, 15]);
    expect(copyShape(point(99, 5), 5, size)).toEqual({ type: 'point', x: 94, y: 10 });
    expect(centeredShape('point', size)).toMatchObject({ type: 'point', x: 50, y: 50 });
    expect(centeredShape('outline', size).points).toHaveLength(8);
    expect(centeredShape('box', size)).not.toHaveProperty('type');
  });

  it('said and described', () => {
    expect(sayRegion(outline(square, { label: 'leaf' }))).toBe('leaf, outline, 4 points, 20×20 at 10, 10');
    expect(sayRegion(point(3, 4))).toBe('Region without a label, point at 3, 4');
    expect(describeShape(point(3, 4))).toBe('(3, 4)');
    expect(describeShape(outline(square), 1)).toBe('(30, 10)');
  });

  it('corners too near each other on screen are left out, the one picked never', () => {
    const near = [[10, 10], [11, 10], [12, 10], [60, 10], [60, 60]];
    const transform = { origin: { x: 0, y: 0 }, scale: 1 }, frame = { ...size, sx: 1, sy: 1 };
    const shown = (scale, options) => cornerLayout(near, frame, { ...transform, scale }, { width: 1000, height: 1000 }, options);
    expect(shown(1).corners.map(c => c.index)).toEqual([0, 3, 4]);
    expect(shown(1, { active: 1 }).corners.map(c => c.index)).toEqual([1, 3, 4]);
    expect(shown(15).corners).toHaveLength(5);
    expect(shown(1).middles.map(m => m.index)).toEqual([2, 3, 4]);
  });

  it('paths, and what to look at', () => {
    expect(outlinePath([[1, 2], [3, 4], [5, 6]], { sx: 2, sy: 1, left: 10, top: 0 })).toMatch(/^M12 2L16 4L20 6Z$/i);
    // around a point there's something to see
    expect(regionToViewport(point(50, 50), size).width).toBeGreaterThan(0.1);
    expect(uniqueRegions([outline(square), outline(corner), outline(square)])).toHaveLength(2);
  });
});

// where things are drawn: in pixels of the screen from the image's corner, whatever the image's size, the zoom and where it is
describe.each([
  ['in its own size', { ...size, sx: 1, sy: 1 }, { origin: { x: 0, y: 0 }, scale: 1 }],
  ['on a smaller preview, zoomed out and moved', { width: 1000, height: 500, sx: 0.25, sy: 0.5 }, { origin: { x: 20, y: -7 }, scale: 0.4 }],
])('drawing an outline %s', (_, frame, transform) => {
  const kx = transform.scale * frame.sx, ky = transform.scale * frame.sy;
  const at = (x, y) => ({ x: transform.origin.x + x, y: transform.origin.y + y });
  const inImage = points => points.map(([x, y]) => [x / kx, y / ky]);
  const drawn = ({ points }) => points.map(([x, y]) => [Math.round(x * kx), Math.round(y * ky)]);
  const clickAt = (drag, x, y, time) => releaseOutline(pressOutline(drag, at(x, y)), at(x, y), transform, time);
  const start = () => startOutline({ frame }, at(0, 0));
  const clicks = (list, drag = start()) => list.reduce((now, [x, y], i) => clickAt(now, x, y, i * 1000).drag, drag);
  const strokeTo = (drag, points) => points.reduce((now, [x, y]) => moveOutline(now, at(x, y), transform), drag);
  const release = drag => releaseOutline(drag, drag.at, transform, 0);

  it('a click a corner; on the first one, it closes', () => {
    const drag = clicks([[10, 10], [60, 10], [60, 60]]);
    expect(drag.points).toHaveLength(3);
    expect(isClosing(drag, at(14, 12), transform)).toBe(true);
    expect(isClosing(clicks([[10, 10], [60, 10]]), at(14, 12), transform)).toBe(false);
    expect(drawn(clickAt(drag, 14, 12, 9000).outline)).toEqual([[10, 10], [60, 10], [60, 60]]);
  });

  it('a double-click ends it, with one corner there', () => {
    const drag = clicks([[10, 10], [60, 10]]);
    const { drag: next } = clickAt(drag, 60, 60, 5000);
    expect(clickAt(next, 61, 60, 5200).outline.points).toHaveLength(3);
    // not as fast: another corner
    expect(clickAt(next, 61, 60, 5500).drag.points).toHaveLength(4);
    // with two corners there's nothing to close
    expect(drawn(clickAt(clickAt(start(), 10, 10, 0).drag, 10, 10, 100).drag)).toEqual([[10, 10]]);
  });

  it('a drag draws around it, and closes when released', () => {
    // the hand shakes, by a pixel of the screen
    const around = Array.from({ length: 61 }, (_, i) => [50 + (30 + i % 2) * Math.cos(i / 10), 50 + (30 + i % 2) * Math.sin(i / 10)]);
    const { outline } = release(strokeTo(pressOutline(start(), at(80, 50)), around));
    expect(outline.w * kx).toBeGreaterThan(55);
    expect(outline.points.length).toBeLessThan(40);
    expect(outline.points.length).toBeGreaterThan(8);
  });

  it('after corners, a drag goes on from them; to the first one, it closes', () => {
    const right = Array.from({ length: 31 }, (_, i) => [20 + i, 10]);
    const { drag } = release(strokeTo(pressOutline(clicks([[10, 10]]), at(20, 10)), right));
    expect(drawn(drag)).toEqual([[10, 10], [20, 10], [50, 10]]);
    const back = release(strokeTo(pressOutline(clicks([[10, 10], [60, 10], [60, 60]]), at(40, 60)), [[30, 50], [12, 12]]));
    expect(drawn(back.outline).slice(0, 4)).toEqual([[10, 10], [60, 10], [60, 60], [40, 60]]);
  });

  it('the last corner is taken back; a few pixels, or a line, aren\'t an outline', () => {
    const drag = clicks([[10, 10], [60, 10], [60, 60]]);
    expect(takeBack(drag).points).toHaveLength(2);
    // clicked again at once: it's there again, it isn't a double-click
    expect(clickAt(takeBack(drag), 60, 60, 2100).drag.points).toHaveLength(3);
    expect(finishOutline(takeBack(drag), transform)).toBe(null);
    expect(finishOutline({ ...drag, points: inImage([[1, 1], [2, 1], [2, 2]]) }, transform)).toBe(null);
    expect(drawn({ points: outlineSoFar({ ...drag, at: at(5, 90) }, transform) }).at(-1)).toEqual([5, 90]);
  });

  it('1000 points at most, however long they draw', () => {
    const shaky = Array.from({ length: 3000 }, (_, i) => [50 + (40 + i % 2 * 5) * Math.cos(i / 480), 50 + (40 + i % 2 * 5) * Math.sin(i / 480)]);
    const { points } = finishOutline({ frame, points: inImage(shaky) }, transform);
    expect(points.length).toBeLessThanOrEqual(1000);
    expect(points.length).toBeGreaterThan(8);
  });

  it('corners stay in the image', () => {
    expect(drawn(clickAt(start(), 500, -20, 0).drag)).toEqual([[100, 0]]);
  });
});
