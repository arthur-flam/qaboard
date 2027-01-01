// @ts-check
// Descriptions are plain text, where people write Markdown out of habit: without its marks, one line has more of what they say.
// People and tools write anything, as long as they like: each step reads the text once, whatever is in it

// `**bold**` => `bold`, for one kind of mark. The one that closes isn't after a space, and the one that opens isn't before one
/** @type {(line: string, mark: string) => string} */
const without_pairs = (line, mark) => {
  const { length } = mark;
  let said = '', from = 0;
  let open = line.indexOf(mark);
  while (open >= 0) {
    if (!/\S/.test(line.charAt(open + length))) { open = line.indexOf(mark, open + 1); continue; }
    let close = line.indexOf(mark, open + length + 1);
    while (close >= 0 && /\s/.test(line.charAt(close - 1))) close = line.indexOf(mark, close + 1);
    // none for this one: none for the next ones
    if (close < 0) break;
    said += line.slice(from, open) + line.slice(open + length, close);
    from = close + length;
    open = line.indexOf(mark, from);
  }
  return said + line.slice(from);
};

/** @type {(text: string) => string} */
export const without_marks = text => text
  .replace(/!?\[([^[\]]*)\]\([^()\s]*\)/g, '$1')
  .split('\n').map(line => ['**', '__', '~~', '`'].reduce(without_pairs, line.replace(/^\s*(?:#{1,6}|>|[-*+])\s+/, ''))).join('\n')
  .replace(/(?<![\w*_])([*_])(?=[^\s*_])([^*_\n]+)(?<=\S)\1(?![\w*_])/g, '$2');
