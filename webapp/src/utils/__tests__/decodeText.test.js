/** Run with: cd webapp && npx vitest run src/utils/__tests__/decodeText */
import { decode_text } from '../decodeText';

const bytes = (...list) => new Uint8Array(list);
const utf8 = text => new TextEncoder().encode(text);

test('UTF-8, without its mark', () => {
  expect(decode_text(utf8('Le café 🎧'))).toEqual({ text: 'Le café 🎧', encoding: 'utf-8' });
  expect(decode_text(bytes(0xEF, 0xBB, 0xBF, 0x61))).toEqual({ text: 'a', encoding: 'utf-8' });
  expect(decode_text(bytes())).toEqual({ text: '', encoding: 'utf-8' });
  expect(decode_text(utf8('é').buffer)).toEqual({ text: 'é', encoding: 'utf-8' });
});

test('not UTF-8: as Windows wrote it', () => {
  // "café €"
  expect(decode_text(bytes(0x63, 0x61, 0x66, 0xE9, 0x20, 0x80))).toEqual({ text: 'café €', encoding: 'windows-1252' });
});

test('UTF-16 with its mark', () => {
  expect(decode_text(bytes(0xFF, 0xFE, 0xE9, 0x00, 0x0A, 0x00))).toEqual({ text: 'é\n', encoding: 'utf-16le' });
  expect(decode_text(bytes(0xFE, 0xFF, 0x00, 0xE9))).toEqual({ text: 'é', encoding: 'utf-16be' });
});

test('a character cut where the reading stopped is left out: still UTF-8', () => {
  const text = utf8('ab🎧');
  for (const length of [3, 4, 5]) expect(decode_text(text.slice(0, length), { is_partial: true })).toEqual({ text: 'ab', encoding: 'utf-8' });
  // but at the end of the file, it isn't one
  expect(decode_text(text.slice(0, 3)).encoding).toBe('windows-1252');
  // nor in the middle
  expect(decode_text(bytes(0xE9, 0x61, 0x62), { is_partial: true })).toEqual({ text: 'éab', encoding: 'windows-1252' });
  expect(decode_text(bytes(0xFF, 0xFE, 0xE9, 0x00, 0x0A), { is_partial: true }).text).toBe('é');
});
