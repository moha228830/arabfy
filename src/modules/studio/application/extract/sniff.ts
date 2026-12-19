// What a file is, from its bytes (spec §12.5). The name is never used to decide
// the kind: it is only compared afterwards, so a PDF named .docx is refused.

export type Sniffed = 'pdf' | 'zip' | 'legacy_office' | 'text' | 'other';

const startsWith = (bytes: Uint8Array, signature: readonly number[], at = 0): boolean => signature.every((byte, i) => bytes[at + i] === byte);

/** PDF readers accept the header anywhere in the first kilobyte; so does this. */
function hasPdfHeader(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 5 <= head.byteLength; i++) {
    if (startsWith(head, [0x25, 0x50, 0x44, 0x46, 0x2d], i)) return true;
  }
  return false;
}

/** Whether the bytes could be text: no NUL and no other control byte except tab, newline, form feed, return. */
function looksLikeText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  if (head.byteLength === 0) return false;
  if (startsWith(head, [0xff, 0xfe]) || startsWith(head, [0xfe, 0xff])) return true;
  return head.every((byte) => byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d);
}

export function sniff(bytes: Uint8Array): Sniffed {
  if (hasPdfHeader(bytes)) return 'pdf';
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return 'zip';
  if (startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'legacy_office';
  if (looksLikeText(bytes)) return 'text';
  return 'other';
}

export type ClaimedKind = 'pdf' | 'docx' | 'xlsx' | 'text';

const BY_EXTENSION: Readonly<Record<string, ClaimedKind>> = {
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  csv: 'text',
  txt: 'text',
  tsv: 'text',
};

/** What the name claims, if it names a kind this module reads. */
export function claimedKind(name: string): ClaimedKind | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  return BY_EXTENSION[name.slice(dot + 1).toLowerCase()];
}
