/**
 * Lines of text files that people annotate: what they quote, whether they're still there, what's selected (textLines.js).
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/textLines
 */
import { at_line, between, columns_of, end_by, has_changed, lines_of, max_quote, moved_by, moved_to, next_at_line, plain_text, quote_of, step_region } from '../textLines';

const lines = ['boot', 'frame 1', 'overheating', 'frame 2', '', 'frame 1', 'overheating'];
const region = (id, first_line, last_line, more) => ({ id, first_line, last_line, ...more });

test('lines, whatever the system that wrote them; the colors of terminals are not text', () => {
  expect(lines_of('a\r\nb\nc\rd')).toEqual(['a', 'b', 'c', 'd']);
  expect(plain_text('\u001b[31mERROR\u001b[0m disk')).toBe('ERROR disk');
});

test('the quote: the lines, both ends included, 1000 characters at most', () => {
  expect(quote_of(lines, 2, 3)).toBe('frame 1\noverheating');
  expect(quote_of(lines, 5, 5)).toBe('');
  expect(quote_of(lines, 7, 12)).toBe('overheating');
  expect(quote_of(['x'.repeat(3000)], 1, 1)).toHaveLength(max_quote);
});

test('whether the file changed since, and where the lines are now', () => {
  const marked = { first_line: 2, last_line: 3, quote: 'frame 1\noverheating' };
  expect(has_changed(lines, marked)).toBe(false);
  // written on Windows, or cut: the same lines
  expect(has_changed(lines, { ...marked, quote: 'frame 1\r\noverhea' })).toBe(false);
  // without a quote, nobody can tell
  expect(has_changed(lines, { ...marked, quote: null })).toBe(false);
  // two lines were added at the top
  const now = ['new', 'new', ...lines];
  expect(has_changed(now, marked)).toBe(true);
  // the nearest: they're there twice
  expect(moved_to(now, marked)).toEqual({ first_line: 4, last_line: 5 });
  expect(moved_to(['something else'], marked)).toBe(null);
  // the last line, when there were two: the file ends before the second
  expect(moved_to(['new', 'overheating'], { first_line: 1, last_line: 2, quote: 'overheating' })).toBe(null);
});

test('those that cross have a column each in the margin, that the next ones use again', () => {
  expect(columns_of([region('c', 5, 6), region('a', 1, 4), region('b', 3, 5)])).toEqual({ a: 0, b: 1, c: 0 });
  // on the same line, even the last one of the other
  expect(columns_of([region('a', 1, 4), region('b', 4, 5)])).toEqual({ a: 0, b: 1 });
});

test('a click selects the shortest at that line, then the others', () => {
  const regions = [region('long', 1, 9), region('short', 3, 4), region('else', 6, 6)];
  expect(at_line(regions, 3).map(r => r.id)).toEqual(['short', 'long']);
  expect(next_at_line(regions, 3, null).id).toBe('short');
  expect(next_at_line(regions, 3, 'short').id).toBe('long');
  expect(next_at_line(regions, 3, 'long').id).toBe('short');
  expect(next_at_line(regions, 20, 'long')).toBe(null);
});

test('[ and ] go through them, from where people are', () => {
  const regions = [region('b', 5, 6), region('a', 1, 4), region('c', 8, 8)];
  expect(step_region(regions, 'a', 1).id).toBe('b');
  expect(step_region(regions, 'a', -1).id).toBe('c');
  expect(step_region(regions, null, 1, 6).id).toBe('c');
  expect(step_region(regions, null, -1, 6).id).toBe('b');
  expect(step_region([], null, 1)).toBe(null);
});

test('moved and extended within the file', () => {
  expect(moved_by(region('a', 2, 4), -5, 10)).toEqual({ first_line: 1, last_line: 3 });
  expect(moved_by(region('a', 2, 4), 50, 10)).toEqual({ first_line: 8, last_line: 10 });
  expect(end_by(region('a', 2, 4), -10, 10)).toEqual({ first_line: 2, last_line: 2 });
  expect(end_by(region('a', 2, 4), 10, 10)).toEqual({ first_line: 2, last_line: 10 });
  expect(between(7, 3, 5)).toEqual({ first_line: 3, last_line: 5 });
});
