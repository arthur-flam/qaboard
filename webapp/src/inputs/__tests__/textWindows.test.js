/**
 * Text files read by parts, whose lines keep their numbers (textWindows.js).
 * Run with: cd webapp && npx vitest run src/inputs/__tests__/textWindows
 */
import { lines_of, without_last_end } from '../textLines';
import { file_start, find_pattern, find_place, find_text, line_ends, place_before, read_window } from '../textWindows';

const bytes_of = text => new TextEncoder().encode(text);
const reader = data => {
  const bytes = typeof data === 'string' ? bytes_of(data) : data;
  return vi.fn(async (from, to) => ({ bytes: bytes.subarray(from, to), size: bytes.length }));
};
const log = Array.from({ length: 1000 }, (_, i) => `line ${i + 1}${i + 1 === 700 ? ' ERROR é' : ''}`);
const text_of = window => lines_of(without_last_end(window.text));

test('lines are counted like the editor does, wherever the parts are cut', async () => {
  expect(line_ends(bytes_of('a\r\nb\rc\nd'))).toEqual({ count: 3, last: 7, count_to_last: 3 });
  const text = 'a\r\nb\rc\n\r\n\nd\r\n';
  for (let chunk = 1; chunk < 8; chunk++) {
    const { lines, end } = await find_place(reader(text), { chunk });
    expect([chunk, lines, end]).toEqual([chunk, lines_of(without_last_end(text)).length, { byte: text.length, line: 7 }]);
  }
  expect(lines_of(without_last_end('a\nb\n\n'))).toEqual(['a', 'b', '']);
});

test('the start, then what follows: no line is missing nor cut', async () => {
  const read = reader(`${log.join('\n')}\n`);
  let place = file_start;
  const seen = [];
  while (place) {
    const part = await read_window(read, place, { bytes: 777 });
    expect(part.place.line).toBe(seen.length + 1);
    seen.push(...text_of(part));
    place = part.next;
  }
  expect(seen).toEqual(log);
});

test('a line, by its number: from the nearest place known; one the file does not have', async () => {
  for (const end of ['\n', '\r\n']) {
    const read = reader(log.join(end));
    const known = [];
    const { place, lines } = await find_place(read, { line: 700, chunk: 100, onPlace: at => known.push(at) });
    expect([place.line, lines]).toEqual([700, undefined]);
    expect(text_of(await read_window(read, place, { bytes: 100 }))[0]).toBe('line 700 ERROR é');
    read.mockClear();
    expect((await find_place(read, { line: 700, from: known.at(-1), chunk: 100 })).place).toEqual(place);
    expect(read.mock.calls.length).toBeLessThan(3);
    expect((await find_place(read, { line: 5000, chunk: 100 })).lines).toBe(1000);
    // around it
    const before = await place_before(read, place, 50);
    expect(text_of(await read_window(read, before, { bytes: 100 }))[0]).toBe(`line ${before.line}`);
    expect(before.line).toBeLessThan(700);
  }
});

test.each(['\n', ''])('the end of the file, that ends with %j', async last => {
  const read = reader(log.join('\n') + last);
  const { place, end, lines } = await find_place(read, { chunk: 100 });
  expect([lines, place.line]).toEqual([1000, 1000]);
  const part = await read_window(read, await place_before(read, end, 200), { bytes: 200 });
  expect([part.more, text_of(part).at(-1), part.place.line + text_of(part).length - 1]).toEqual([false, 'line 1000', 1000]);
});

test('what Find looks for, further than what shows', async () => {
  const read = reader(log.join('\n'));
  const pattern = find_pattern({ searchString: 'error' });
  for (const chunk of [20, 100, 1e6]) expect(await find_text(read, pattern, { chunk })).toMatchObject({ line: 700, column: 10, length: 5 });
  expect(await find_text(read, find_pattern({ searchString: 'error', matchCase: true }), { chunk: 100 })).toBeNull();
  expect(await find_text(read, find_pattern({ searchString: 'ERR', wholeWord: true }))).toBeNull();
  expect(await find_text(read, find_pattern({ searchString: '^line 9\\d$', isRegex: true }), { chunk: 100 })).toMatchObject({ line: 90 });
  // the special characters of what's typed are only characters
  expect(await find_text(read, find_pattern({ searchString: 'line.7' }))).toBeNull();
  expect(find_pattern({ searchString: '(', isRegex: true })).toBeNull();
  expect(find_pattern({ searchString: '' })).toBeNull();
  // the colors of terminals don't show: not in the way
  expect(await find_text(reader('a\n\u001b[31mERR\u001b[0mOR b'), pattern)).toMatchObject({ line: 2, column: 1 });
});

test('Find from the start, up to what shows: a match that shows already is not another one', async () => {
  const read = reader(log.join('\n'));
  const { place } = await find_place(read, { line: 650 });
  for (const chunk of [20, 100, 1e6]) {
    expect(await find_text(read, /error/i, { until: place.byte, chunk })).toBeNull();
    expect(await find_text(read, /line 649$/m, { until: place.byte, chunk })).toMatchObject({ line: 649 });
  }
});

test('a line longer than what is read at once', async () => {
  const read = reader(`${'x'.repeat(500)}ERROR\nb`);
  expect(await find_text(read, /ERROR/, { chunk: 50 })).toMatchObject({ line: 1, column: 501 });
  const part = await read_window(read, file_start, { bytes: 50 });
  expect([part.more, part.next, part.text.length]).toEqual([true, null, 50]);
  expect((await find_place(read, { line: 2, chunk: 50 })).place).toEqual({ byte: 506, line: 2 });
});

test('UTF-16: its start shows, we can\'t go further', async () => {
  const text = 'ab\ncd\nef';
  const bytes = new Uint8Array([0xFF, 0xFE, ...[...text].flatMap(c => [c.charCodeAt(0), 0])]);
  expect(await read_window(reader(bytes), file_start, { bytes: 15 })).toMatchObject({ text: 'ab\ncd\n', more: true, can_move: false, next: null, encoding: 'utf-16le' });
});
