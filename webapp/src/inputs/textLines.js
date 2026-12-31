// Lines of a text file: what's marked on them, without the editor that shows them (TextInput.jsx).
// Lines are numbered from 1, both ends included, like editors and `region: {type: 'lines', first_line, last_line, quote}`.

// oxlint-disable-next-line no-control-regex -- they're what it's about
const ansi = /[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[a-zA-Z\d]*)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]))/g;
// The colors of terminals aren't text
export const plain_text = text => text.replace(ansi, '');
// The end of the last line isn't another line, empty: "a\nb\n" has two
export const without_last_end = text => text.replace(/(\r\n|\r|\n)$/, '');
export const lines_of = text => text.split(/\r\n|\r|\n/);

export const max_quote = 1000;
// What's kept of the lines, to show them without the file, and to tell that it changed since
export const quote_of = (lines, first, last) => {
  let quote = '';
  for (let i = first - 1; i < Math.min(last, lines.length) && quote.length < max_quote; i++) quote += `${i >= first ? '\n' : ''}${lines[i]}`;
  return quote.slice(0, max_quote);
};
const comparable = quote => plain_text(quote).replace(/\r\n?/g, '\n').trimEnd();
// Whether the lines aren't those that were marked. Without a quote, we can't tell
export const has_changed = (lines, { first_line, last_line, quote }) => {
  if (!quote?.trim()) return false;
  return !quote_of(lines, first_line, last_line).startsWith(comparable(quote));
};
// Where these lines are now: {first_line, last_line}, the nearest to where they were; null when they aren't there anymore
export const moved_to = (lines, { first_line, last_line, quote }) => {
  const wanted = comparable(quote ?? '');
  if (!wanted) return null;
  const start = wanted.split('\n')[0], count = last_line - first_line;
  let found = null;
  lines.forEach((line, i) => {
    const first = i + 1, last = first + count;
    if (!line.startsWith(start) || last > lines.length || (found !== null && Math.abs(first - first_line) >= Math.abs(found - first_line))) return;
    if (quote_of(lines, first, last).startsWith(wanted)) found = first;
  });
  return found === null ? null : { first_line: found, last_line: found + count };
};

// Those that cross each have their own column in the margin: {id: 0, 1, 2...}. Like appointments in a calendar
export const max_columns = 4;
export const columns_of = regions => {
  const ends = [], columns = {};
  for (const region of in_order(regions)) {
    const free = ends.findIndex(end => end < region.first_line);
    const column = free === -1 ? ends.length : free;
    ends[column] = region.last_line;
    columns[region.id] = Math.min(column, max_columns - 1);
  }
  return columns;
};
export const in_order = regions => regions.toSorted((a, b) => a.first_line - b.first_line || b.last_line - a.last_line);

// Those at a line, the shortest first: what a click selects, then the next one
export const at_line = (regions, line) => regions.filter(r => r.first_line <= line && line <= r.last_line)
  .toSorted((a, b) => (a.last_line - a.first_line) - (b.last_line - b.first_line) || b.first_line - a.first_line);
export const next_at_line = (regions, line, selected) => {
  const here = at_line(regions, line);
  return here[(here.findIndex(r => r.id === selected) + 1) % (here.length || 1)] ?? null;
};
// The one before (-1) or after (1) the one selected, else the first from the line `from`
export const step_region = (regions, selected, step, from = 1) => {
  const ordered = in_order(regions);
  if (ordered.length === 0) return null;
  const index = ordered.findIndex(r => r.id === selected);
  if (index >= 0) return ordered[(index + step + ordered.length) % ordered.length];
  return step > 0 ? ordered.find(r => r.first_line >= from) ?? ordered[0] : ordered.findLast(r => r.first_line < from) ?? ordered.at(-1);
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
// Moved by some lines, within the file
export const moved_by = ({ first_line, last_line }, step, count) => {
  const by = clamp(step, 1 - first_line, Math.max(0, count - last_line));
  return { first_line: first_line + by, last_line: last_line + by };
};
// Its last line further, or nearer: one line at least
export const end_by = ({ first_line, last_line }, step, count) => ({ first_line, last_line: clamp(last_line + step, first_line, Math.max(count, first_line)) });
// Between two lines, whichever comes first
export const between = (a, b, count) => ({ first_line: clamp(Math.min(a, b), 1, count), last_line: clamp(Math.max(a, b), 1, count) });
// Where lines are in the part of the file that shows, `offset` lines after its start, and back
export const in_part = (range, offset) => offset ? { ...range, first_line: range.first_line - offset, last_line: range.last_line - offset } : range;
export const in_file = (range, offset) => in_part(range, -offset);
