// A text file too large to show whole: a part of it at a time, whose lines keep their numbers in the file. Nothing here keeps more than a
// part in memory, whatever the file's size: to know a line's number, those before it are counted as they're read.
// A "place" is where a line starts: {byte, line}, always after a "\n" (or the start). `read(from, to, signal)` => {bytes, size: the file's}.
import { decode_text } from "../utils/decodeText";
import { lines_of, plain_text } from "./textLines";

export const file_start = { byte: 0, line: 1 };
// what shows at once: browsers can't show much more, nobody can read it
export const shown_bytes = 5 * 1024 ** 2;
const chunk_bytes = 4 * 1024 ** 2;
// a line longer than this is searched in pieces
const max_line_bytes = 64 * 1024 ** 2;
const LF = 10, CR = 13;

// Lines end with \n, \r\n or \r, like in the editor and in Python. `after_cr`: the bytes before ended with \r.
// => {count: the line ends, last: just after the last \n (-1: none), count_to_last: those up to there}
export const line_ends = (bytes, after_cr = false) => {
  let count = 0, last = -1, count_to_last = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (byte === CR) count++;
    else if (byte === LF) {
      if (!(i > 0 ? bytes[i - 1] === CR : after_cr)) count++;
      last = i + 1;
      count_to_last = count;
    }
  }
  return { count, last, count_to_last };
};

const is_utf16 = bytes => (bytes[0] === 0xFF && bytes[1] === 0xFE) || (bytes[0] === 0xFE && bytes[1] === 0xFF);

// What shows from a place. `next`: the place after it, null at the end of the file, or when we can't tell (`more`: it goes on)
export const read_window = async (read, place = file_start, { bytes: wanted = shown_bytes, signal } = {}) => {
  const { bytes, size } = await read(place.byte, place.byte + wanted, signal);
  const more = place.byte + bytes.length < size;
  // its lines don't end with a byte: only its start shows
  const utf16 = place.byte === 0 && is_utf16(bytes);
  const { last, count_to_last } = more && !utf16 ? line_ends(bytes) : { last: -1 };
  const { text, encoding } = decode_text(last > 0 ? bytes.subarray(0, last) : bytes, { is_partial: more && last <= 0 });
  const whole_lines = utf16 && more ? text.slice(0, text.lastIndexOf('\n') + 1) || text : text;
  return { place, text: plain_text(whole_lines), encoding, size, more, can_move: !utf16, next: last > 0 ? { byte: place.byte + last, line: place.line + count_to_last } : null };
};

// The place of a line, or of the nearest before it that starts after a \n. Without `line`: of the last one.
// => {place, and once the end was reached: end: its {byte, line}, lines: how many the file has}. onPlace: places on the way, to start from later
export const find_place = async (read, { line: wanted = Infinity, from = file_start, onProgress, onPlace, signal, chunk = chunk_bytes } = {}) => {
  let { byte, line } = from, place = from, after_cr = false, ends_line = true;
  while (true) {
    const { bytes, size } = await read(byte, byte + chunk, signal);
    signal?.throwIfAborted();
    const { count, last, count_to_last } = line_ends(bytes, after_cr);
    if (bytes.length > 0) ends_line = [CR, LF].includes(bytes.at(-1));
    // the end of the last line doesn't start another one
    const is_end = byte + bytes.length >= size;
    const all = is_end && { end: { byte: byte + bytes.length, line: line + count }, lines: line + count - (ends_line ? 1 : 0) };
    if (line + count >= wanted) {
      let at = line;
      for (let i = 0; i < bytes.length; i++) {
        // (its \n, when it ends with \r\n)
        if (at >= wanted && !(bytes[i] === LF && bytes[i - 1] === CR)) break;
        if (bytes[i] === CR) at++;
        else if (bytes[i] === LF) {
          if (!(i > 0 ? bytes[i - 1] === CR : after_cr)) at++;
          if (byte + i + 1 < size) place = { byte: byte + i + 1, line: at };
        }
      }
      return { place, ...all };
    }
    const inside = byte + last < size ? { last, count_to_last } : line_ends(bytes.subarray(0, -1), after_cr);
    if (inside.last > 0) {
      place = { byte: byte + inside.last, line: line + inside.count_to_last };
      onPlace?.(place);
    }
    after_cr = bytes.at(-1) === CR;
    byte += bytes.length;
    line += count;
    onProgress?.(size ? byte / size : 1);
    if (is_end) return { place, ...all };
  }
};

// A place some bytes before another one: what's around a line, not only what follows
export const place_before = async (read, { byte, line }, bytes, signal) => {
  const from = Math.max(0, byte - bytes);
  if (from === 0) return file_start;
  const { bytes: before } = await read(from, byte, signal);
  const first = before.indexOf(LF) + 1;
  if (first === 0 || first >= before.length) return null;
  return { byte: from + first, line: line - line_ends(before.subarray(first)).count };
};

// What the editor's "Find" looks for (its state), as a RegExp for the rest of the file. null: nothing, or more than a line
export const find_pattern = ({ searchString, isRegex, wholeWord, matchCase } = {}) => {
  if (!searchString || searchString.includes('\n')) return null;
  const source = isRegex ? searchString : searchString.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    return new RegExp(wholeWord ? `(?<!\\w)(?:${source})(?!\\w)` : source, matchCase ? 'm' : 'mi');
  } catch {
    // being typed
    return null;
  }
};

// The first match from a place, before the byte `until` (where a line starts): {line, column, length, near: a place before it}, or null
export const find_text = async (read, pattern, { from = file_start, until = Infinity, onProgress, signal, chunk = chunk_bytes } = {}) => {
  let place = from, wanted = chunk;
  while (true) {
    const { bytes, size } = await read(place.byte, Math.min(place.byte + wanted, until), signal);
    signal?.throwIfAborted();
    const at_end = place.byte + bytes.length >= Math.min(size, until);
    const { last, count, count_to_last } = line_ends(bytes);
    if (!at_end && last < 0 && wanted < max_line_bytes) { wanted *= 2; continue; }
    const cut = !at_end && last > 0;
    const text = plain_text(decode_text(cut ? bytes.subarray(0, last) : bytes, { is_partial: !at_end && !cut }).text);
    const match = pattern.exec(text);
    if (match) {
      const before = lines_of(text.slice(0, match.index));
      return { line: place.line + before.length - 1, column: before.at(-1).length + 1, length: match[0].length, near: place };
    }
    place = { byte: place.byte + (cut ? last : bytes.length), line: place.line + (cut ? count_to_last : count) };
    wanted = chunk;
    onProgress?.(size ? place.byte / size : 1);
    if (at_end) return null;
  }
};
