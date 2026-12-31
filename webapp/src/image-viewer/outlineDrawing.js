// An outline while people draw it: corners clicked one by one, or a line drawn freehand around it, or some of both. Without React or the DOM.
// - A click adds a corner. On the first corner, or twice at the same place, it closes the outline
// - A drag draws freehand. When it's how the outline starts, releasing closes it; else it goes on from there
// - Corners are in the pixels of the image, so that zooming and panning meanwhile doesn't move them
//
// It's one of the drags of regionEditing.js, that lasts between the clicks: { kind: 'outline', frame, points, at, pressed?, stroke?, last? }
//   points: its corners so far, at: where the pointer is on screen, pressed: where it was pressed, while it is,
//   stroke: what it drew since, once it's not a click anymore, last: the last corner clicked, { x, y, time }
import { MIN_DRAG, MIN_DRAWN, screenToFrame } from './regionEditing';
import { LEAST_POINTS, MAX_POINTS, boundsOf, closedOutline, simplify, simplifyToFit } from './shapes';

const DOUBLE_CLICK_MS = 400;
const SAME_PLACE = 5;
// how near the first corner a click closes it
export const CLOSES_AT = 10;
// the hand isn't steady to the pixel: corners nearer to the line than that, on screen, aren't kept
const STEADY = 1.3;
const STROKE_STEP = 2;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const inside = ({ x, y }, { width, height }) => [
  width > 0 ? Math.min(width, Math.max(0, x)) : x,
  height > 0 ? Math.min(height, Math.max(0, y)) : y,
];
const pointAt = (drag, at, transform) => inside(screenToFrame(at, drag.frame, transform), drag.frame);
const onScreen = ([x, y], { sx, sy }, { origin, scale }) => ({ x: origin.x + x * scale * sx, y: origin.y + y * scale * sy });

export const startOutline = (drag, at) => ({ ...drag, kind: 'outline', points: drag.points ?? [], at, from_screen: at, pressed: null, stroke: null, last: null, moved: false });
export const pressOutline = (drag, at) => ({ ...drag, at, from_screen: at, pressed: at, stroke: null });

export const moveOutline = (drag, at, transform) => {
  const next = { ...drag, at, moved: true };
  if (!drag.pressed || (!drag.stroke && distance(at, drag.pressed) < MIN_DRAG)) return next;
  const stroke = drag.stroke ?? [pointAt(drag, drag.pressed, transform)];
  if (drag.stroke && distance(onScreen(stroke.at(-1), drag.frame, transform), at) < STROKE_STEP) return next;
  return { ...next, stroke: [...stroke, pointAt(drag, at, transform)] };
};

// Whether a click there closes it
export const isClosing = (drag, at, transform) => !!at && drag.points.length >= LEAST_POINTS && distance(onScreen(drag.points[0], drag.frame, transform), at) <= CLOSES_AT;

const tolerance = (drag, transform) => STEADY / (transform.scale * Math.max(drag.frame.sx, drag.frame.sy));
// The outline people closed, or null: it surrounds nothing, or a few pixels of the screen
export const finishOutline = (drag, transform) => {
  if (drag.points.length < LEAST_POINTS) return null;
  const outline = closedOutline(drag.points.length > MAX_POINTS ? simplifyToFit(drag.points, tolerance(drag, transform)) : drag.points, drag.frame);
  if (!outline) return null;
  const { w, h } = boundsOf(outline.points);
  return Math.max(w * drag.frame.sx, h * drag.frame.sy) * transform.scale >= MIN_DRAWN ? outline : null;
};
export const takeBack = drag => ({ ...drag, points: drag.points.slice(0, -1), last: null });

// The pointer was released: { drag } goes on, { outline } is closed, {}: nothing's left of it
export const releaseOutline = (drag, at, transform, time) => {
  const { stroke, points, last } = drag;
  const next = { ...drag, at, pressed: null, stroke: null };
  if (stroke) {
    const drawn = simplify(stroke, tolerance(drag, transform));
    const all = { ...next, points: [...points, ...drawn], last: null };
    if (points.length === 0 || isClosing(next, at, transform)) {
      const outline = finishOutline(all, transform);
      return outline ? { outline } : points.length ? { drag: next } : {};
    }
    return { drag: all };
  }
  const twice = !!last && time - last.time < DOUBLE_CLICK_MS && distance(at, last) <= SAME_PLACE;
  if (twice || isClosing(drag, at, transform)) {
    const outline = finishOutline(next, transform);
    return outline ? { outline } : { drag: next };
  }
  return { drag: { ...next, points: [...points, pointAt(drag, at, transform)], last: { ...at, time } } };
};

// What shows of it: its corners, what's being drawn, and up to the pointer
export const outlineSoFar = (drag, transform) => {
  if (drag.stroke) return [...drag.points, ...drag.stroke];
  if (!drag.points.length) return [];
  return isClosing(drag, drag.at, transform) ? [...drag.points, drag.points[0]] : [...drag.points, pointAt(drag, drag.at, transform)];
};
