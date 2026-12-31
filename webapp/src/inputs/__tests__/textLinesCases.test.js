/** How text files are read and quoted, like qaboard/text_lines.py: tests/fixtures/text-lines.json. Run with: cd webapp && npx vitest run src/inputs/__tests__/textLinesCases */
import cases from '../../../../tests/fixtures/text-lines.json';
import { decode_text } from '../../utils/decodeText';
import { lines_of, plain_text, quote_of } from '../textLines';

test.each(cases.decode)('decode $hex', ({ hex, is_partial = false, text, encoding }) => {
  const bytes = new Uint8Array((hex.match(/../g) ?? []).map(byte => parseInt(byte, 16)));
  expect(decode_text(bytes, { is_partial })).toEqual({ text, encoding });
});

test.each(cases.quotes)('quote $first_line-$last_line of $text', ({ text, repeat, first_line, last_line, quote, length }) => {
  const lines = lines_of(plain_text(repeat ? Array(repeat).fill(text).join('\n') : text));
  const found = quote_of(lines, first_line, last_line);
  expect(length ? found.length : found).toBe(length ?? quote);
});
