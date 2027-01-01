import { copied_fields, fits_on, placed } from '../clipboard';

const box = { type: 'bbox', x: 10, y: 20, w: 30, h: 40, image_width: 600, image_height: 300 };
const sound = { type: 'interval', start: 4, end: 6 };
const shown = { ...sound, x: 10, y: 20, w: 30, h: 40 };
const point = { type: 'point', x: 1, y: 2 };
const lines = { type: 'lines', first_line: 1, last_line: 2 };
const whole = { type: 'whole' };
// frames of a tenth of a second
const playing = { duration: 10, snap: time => Math.round(time * 10) / 10 };

it.each([
  ['image', [box, point], [sound, shown, lines, whole]],
  ['audio', [sound], [box, shown, point, lines, whole]],
  ['video', [box, sound, shown], [point, lines, whole]],
  ['text', [], [box, sound, lines, whole]],
  ['other', [], [box, sound, lines, whole]],
])('what can be pasted on: %s', (media, can, cannot) => {
  expect(can.map(fields => fits_on(media, fields))).toEqual(can.map(() => true));
  expect(cannot.map(fields => fits_on(media, fields))).toEqual(cannot.map(() => false));
});

it('a box goes at the same place, inside the image; where it comes from, a bit further each time', () => {
  const size = { width: 600, height: 300 };
  expect(placed(box, { size })).toMatchObject({ x: 10, y: 20, w: 30, h: 40, image_width: 600, image_height: 300 });
  expect(placed(box, { size, shift: 2 })).toMatchObject({ x: 30, y: 40 });
  const small = placed(box, { size: { width: 50, height: 50 }, shift: 3 });
  expect(small.x + small.w).toBeLessThanOrEqual(50);
  // the input's size isn't known: the one it was drawn in
  expect(placed(box)).toMatchObject({ x: 10, image_width: 600 });
});

it('a time stays in the file, as long as it was, on its frames; at another time of a video, the box does not move', () => {
  expect(placed(sound, { playing, time: 9.52 })).toMatchObject({ start: 8, end: 10 });
  expect(placed(sound, { playing, time: 1.234 })).toMatchObject({ start: 1.2, end: 3.2 });
  expect(placed(shown, { playing, size: { width: 600, height: 300 }, shift: 1, time: 1 })).toMatchObject({ x: 10, y: 20, start: 1, end: 3 });
  expect(placed(shown, { playing, size: { width: 600, height: 300 }, shift: 1 })).toMatchObject({ x: 20, y: 30, start: 4, end: 6 });
  // pasted where it was copied
  expect(placed(shown, { playing, size: { width: 600, height: 300 }, shift: 1, time: 4 })).toMatchObject({ x: 20, y: 30, start: 4, end: 6 });
  // longer than what plays there
  expect(placed(sound, { playing: { ...playing, duration: 1 }, time: 0.5 })).toMatchObject({ start: 0, end: 1 });
});

it('copied: what people said and where, not who did nor its id', () => {
  const a = { ...box, id: 7, version: 3, labels: ['car'], description: 'far', color: null, start: null, points: null, created_by: { id: 1 } };
  expect(copied_fields(a, 2)).toEqual({ ...box, group: 2, method: 'manual', labels: ['car'], description: 'far', color: null });
});
