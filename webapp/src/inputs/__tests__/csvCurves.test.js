/**
 * A CSV's columns as curves over its lines (csvCurves.js).
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/csvCurves
 */
import { path_of, read_curves, row_at, row_lines } from '../csvCurves';

const imu = Array.from({ length: 100 }, (_, i) => `${(i / 100).toFixed(2)},${i === 40 ? 9 : 0.1},${25 + i / 100}`);

test('the columns that share values are drawn together, time says when', async () => {
  const curves = await read_curves(['t,ax,temperature', ...imu].join('\n'), { name: 'imu.csv' });
  expect(curves.plots.map(plot => plot.curves.map(curve => curve.name))).toEqual([['ax'], ['temperature']]);
  expect([curves.time, curves.by_default, curves.others]).toEqual([0, true, 0]);
  // the first row is under the header
  expect(curves.lines[0]).toBe(2);
  const burst = curves.plots[0].curves[0];
  expect(burst.x[burst.y.indexOf(9)]).toBe(42);
  expect(row_at(curves.lines, 42)).toBe(40);
});

test('rows are at their line: comments, empty lines, cells of several lines, Windows', async () => {
  const curves = await read_curves('# a log\r\nt,note,v\r\n0,"two\r\nlines",1\r\n\r\n1,b,2\r\n2,c,3\r\n', { name: 'a.csv' });
  expect([...curves.lines]).toEqual([3, 6, 7]);
  expect([...row_lines('a\rb\nc', [0, 2, 4])]).toEqual([1, 2, 3]);
});

test('a later part of the file has the names of its first line', async () => {
  const curves = await read_curves(imu.slice(50).join('\n'), { name: 'imu.csv', header: 't,ax,temperature' });
  expect(curves.table.columns.map(c => c.name)).toEqual(['t', 'ax', 'temperature']);
  expect([curves.lines[0], curves.lines.at(-1)]).toEqual([1, 50]);
});

test('nothing for what has no signals; a list of things only when asked', async () => {
  expect(await read_curves('name,city\na,b\nc,d\ne,f', { name: 'a.csv' })).toBeNull();
  expect(await read_curves('only words', { name: 'a.csv' })).toBeNull();
  expect(await read_curves('t,v\n0,1', { name: 'a.csv' })).toBeNull();
  expect((await read_curves('name,score\na,3\nb,1\nc,2\nd,9', { name: 'a.csv' })).by_default).toBe(false);
});

test('at most 4000 points a curve, a spike still shows, a missing value is a gap', async () => {
  const rows = Array.from({ length: 50000 }, (_, i) => `${i},${i === 33333 ? 50 : 1}`);
  const [{ curves: [{ x, y }], range }] = (await read_curves(['t,v', ...rows].join('\n'), { name: 'a.csv' })).plots;
  expect(x.length).toBeLessThanOrEqual(4000);
  expect([x[y.indexOf(50)], range.max]).toEqual([33335, 50]);
  expect(path_of({ x: [1, 2, 3, 4], y: [0, 10, null, 5] }, { min: 0, max: 10 })).toBe('M0.5 100L1.5 0M3.5 50');
});
