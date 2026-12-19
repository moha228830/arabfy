// Plain text and CSV (spec §12.5): nothing to parse, only to decode strictly. A
// file in an encoding this cannot be sure of is refused rather than guessed at,
// because a guessed Arabic encoding turns a menu into noise the model then trusts.

export type TextVerdict =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: 'bad_encoding' };

const startsWith = (bytes: Uint8Array, signature: readonly number[]): boolean => signature.every((byte, i) => bytes[i] === byte);

/** C0 controls other than tab, newline, form feed and return, and DEL; NUL among them. */
function hasControls(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d) || code === 0x7f) return true;
  }
  return false;
}

function decode(bytes: Uint8Array): string | undefined {
  try {
    if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le', { fatal: true }).decode(bytes.subarray(2));
    if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be', { fatal: true }).decode(bytes.subarray(2));
    // The decoder drops a UTF-8 byte order mark by itself.
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function decodeText(bytes: Uint8Array): TextVerdict {
  const text = decode(bytes);
  if (text === undefined || hasControls(text) || text.includes('\ufffd')) return { ok: false, reason: 'bad_encoding' };
  return { ok: true, text };
}
