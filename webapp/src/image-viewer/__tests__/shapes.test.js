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
  });

  it('moves inside the image, whole', () => {
    expect(moveShape(outline(square), 90, 5, size).points).toEqual([[80, 15], [100, 15], [100, 35], [80, 35]]);
    expect(moveShape(point(5, 5), -20, 1, size)).toEqual({ type: 'point', x: 0, y: 6 });
  });

  it('corners: moved, added, removed, never less than 3', () => {
    expect(moveCorner(square, 2, { x: 50, y: 500 }, size)).toMatchObject({ points: [[10, 10], [30, 10], [50, 100], [10, 30]], w: 40, h: 90 });
    expect(addCorner(square, 0, { x: 20, y: 5 }, size).points).toHaveLength(5);
    expect(splitEdge(square, 3, size).points.at(-1)).toEqual([10, 20]);
    expect(removeCorner(square, 0, size).points).toEqual([[30, 10], [30, 30], [10, 30]]);
    expect(removeCorner(square.slice(1), 0, size)).toBe(null);
  });

  it('an outline is hit by its shape, a point around it', () => {
    expect(isInside(corner, 5, 50)).toBe(true);
    expect(isInside(corner, 40, 40)).toBe(false);
    expect(distanceToOutline(corner, 40, 14)).toBe(4);
    const regions = [outline(corner, { id: 'l' }), { id: 'box', x: 0, y: 0, w: 100, h: 100 }, point(5, 5, { id: 'p' })];
    const at = (x, y, least = 8) => regionsAt(regions, { x, y }, size, least).map(i => regions[i].id);
    expect(at(40, 40)).toEqual(['box']);
    expect(at(5, 40)).toEqual(['l', 'box']);
    // the point first, whatever is under it
    expect(at(7, 6)).toEqual(['p', 'l', 'box']);
    // just outside the line
    expect(at(40, 12)).toEqual(['l', 'box']);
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
    expect(closedOutline([...square, square[0]], size).points).toEqual(square);
    expect(closedOutline([[0, 5], [10, 5], [30, 5]], size)).toBe(null);
    // a figure of eight surrounds something
    expect(closedOutline([[0, 0], [10, 10], [10, 0], [0, 10]], size)).not.toBe(null);
    expect(areaOf(square)).toBe(400);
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

describe('drawing an outline', () => {
  const transform = { origin: { x: 0, y: 0 }, scale: 1 };
  const frame = { ...size, sx: 1, sy: 1 };
  const clickAt = (drag, x, y, time) => releaseOutline(pressOutline(drag, { x, y }), { x, y }, transform, time);
  const start = () => startOutline({ frame }, { x: 0, y: 0 });
  const clicks = (list, drag = start()) => list.reduce((now, [x, y], i) => clickAt(now, x, y, i * 1000).drag, drag);

  it('a click a corner; on the first one, it closes', () => {
    const drag = clicks([[10, 10], [60, 10], [60, 60]]);
    expect(drag.points).toHaveLength(3);
    expect(isClosing(drag, { x: 14, y: 12 }, transform)).toBe(true);
    expect(isClosing(clicks([[10, 10], [60, 10]]), { x: 14, y: 12 }, transform)).toBe(false);
    expect(clickAt(drag, 14, 12, 9000).outline.points).toEqual([[10, 10], [60, 10], [60, 60]]);
  });

  it('a double-click ends it, with one corner there', () => {
    const drag = clicks([[10, 10], [60, 10]]);
    const { drag: next } = clickAt(drag, 60, 60, 5000);
    expect(clickAt(next, 61, 60, 5200).outline.points).toHaveLength(3);
    // with two corners there's nothing to close
    expect(clickAt(clickAt(start(), 10, 10, 0).drag, 10, 10, 100)).toMatchObject({ drag: { points: [[10, 10]] } });
  });

  it('a drag draws around it, and closes when released', () => {
    let drag = pressOutline(start(), { x: 80, y: 50 });
    for (let i = 0; i <= 60; i++) drag = moveOutline(drag, { x: 50 + 30 * Math.cos(i / 10), y: 50 + 30 * Math.sin(i / 10) }, transform);
    const { outline: drawn } = releaseOutline(drag, drag.at, transform, 0);
    expect(drawn.w).toBeGreaterThan(55);
    expect(drawn.points.length).toBeLessThan(40);
    expect(drawn.points.length).toBeGreaterThan(8);
  });

  it('after corners, a drag goes on from them', () => {
    let drag = pressOutline(clicks([[10, 10]]), { x: 20, y: 10 });
    for (let i = 0; i <= 30; i++) drag = moveOutline(drag, { x: 20 + i, y: 10 }, transform);
    const { drag: next } = releaseOutline(drag, drag.at, transform, 0);
    expect(next.points).toEqual([[10, 10], [20, 10], [50, 10]]);
  });

  it('the last corner is taken back; a few pixels, or a line, aren\'t an outline', () => {
    const drag = clicks([[10, 10], [60, 10], [60, 60]]);
    expect(takeBack(drag).points).toHaveLength(2);
    expect(finishOutline(takeBack(drag), transform)).toBe(null);
    expect(finishOutline({ ...drag, points: [[1, 1], [2, 1], [2, 2]] }, transform)).toBe(null);
    expect(outlineSoFar({ ...drag, at: { x: 5, y: 90 } }, transform).at(-1)).toEqual([5, 90]);
  });

  it('corners stay in the image', () => {
    expect(clickAt(start(), 500, -20, 0).drag.points).toEqual([[100, 0]]);
  });
});
