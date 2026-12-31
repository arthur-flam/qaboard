// @ts-check
// The text of a file whose encoding nobody says: UTF-16 when it starts with its mark, UTF-8 when that's what the bytes are, else windows-1252, what
// European Windows programs write (latin-1 is the same but for a few signs). Imports nothing: anything can use it.

// A character can be cut at the end of what was read of a file: `stream` leaves it out instead of an error
/** @type {(bytes: Uint8Array, encoding: string, fatal: boolean, is_partial: boolean) => string} */
const read = (bytes, encoding, fatal, is_partial) => new TextDecoder(encoding, { fatal }).decode(bytes, { stream: is_partial });

/**
 * `is_partial`: the file goes on after these bytes.
 * @typedef {'utf-8' | 'utf-16le' | 'utf-16be' | 'windows-1252'} TextEncoding
 * @type {(data: Uint8Array | ArrayBuffer, options?: { is_partial?: boolean }) => { text: string, encoding: TextEncoding }}
 */
export const decode_text = (data, { is_partial = false } = {}) => {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const utf16 = bytes[0] === 0xFF && bytes[1] === 0xFE ? 'utf-16le' : bytes[0] === 0xFE && bytes[1] === 0xFF ? 'utf-16be' : null;
  if (utf16) return { text: read(bytes, utf16, false, is_partial), encoding: utf16 };
  try {
    return { text: read(bytes, 'utf-8', true, is_partial), encoding: 'utf-8' };
  } catch {
    return { text: read(bytes, 'windows-1252', false, is_partial), encoding: 'windows-1252' };
  }
};
