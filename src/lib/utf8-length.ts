/**
 * Counts UTF-8 bytes of a JS string in one pass without allocating a buffer.
 * Lone surrogates count as 3 bytes (matching TextEncoder's U+FFFD replacement).
 * Stops early once the running byte count passes `stopAfter`.
 */
export function utf8ByteLength(text: string, stopAfter?: number): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (stopAfter !== undefined && bytes > stopAfter) return bytes;
  }
  return bytes;
}
