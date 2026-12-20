// What may be attached (spec 12.1, 12.5), decided from the bytes: the name is only compared
// with what the bytes are, so a script named menu.pdf, or a picture named menu.docx, is
// refused here, before anything is kept. The same rules guard the shelf in memory and the one
// in the database, and the database repeats the size and the type as constraints.
import { DEFAULT_EXTRACT_LIMITS, inspectZip } from '../extract/index.ts';

export const ATTACHMENT_LIMITS = { maxFiles: 10, maxFileBytes: 6 * 1024 * 1024, maxNameChars: 120 } as const;

export type AttachmentMediaType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'text/plain'
  | 'text/csv'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif';

export type RefusedAttachment = 'empty' | 'too_large' | 'bad_name' | 'bad_type';

export type CheckedAttachment =
  | { readonly ok: true; readonly name: string; readonly mediaType: AttachmentMediaType }
  | { readonly ok: false; readonly reason: RefusedAttachment };

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The names a kind of file may carry. */
const EXTENSIONS: Readonly<Record<AttachmentMediaType, readonly string[]>> = {
  'application/pdf': ['pdf'],
  [DOCX]: ['docx'],
  [XLSX]: ['xlsx'],
  'text/plain': ['txt', 'md', 'json', 'tsv'],
  'text/csv': ['csv'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
};

/** Only the last segment of what the browser says, no control characters. */
export function cleanName(raw: string): string | undefined {
  const last = raw.split(/[\\/]/u).at(-1) ?? '';
  const name = last.replaceAll(/\p{Cc}/gu, '').trim();
  return name === '' || name.length > ATTACHMENT_LIMITS.maxNameChars ? undefined : name;
}

const at = (bytes: Uint8Array, signature: readonly number[], from = 0): boolean => signature.every((byte, i) => bytes[from + i] === byte);
const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));

function pictureOf(bytes: Uint8Array): AttachmentMediaType | undefined {
  if (at(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at(bytes, ascii('RIFF')) && at(bytes, ascii('WEBP'), 8)) return 'image/webp';
  if (at(bytes, ascii('GIF87a')) || at(bytes, ascii('GIF89a'))) return 'image/gif';
  return undefined;
}

function isText(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 8192);
  return head.every((byte) => byte >= 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d);
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 5 <= head.byteLength; i++) if (at(head, ascii('%PDF-'), i)) return true;
  return false;
}

/** What the bytes are, among the types this accepts. */
function mediaTypeOf(bytes: Uint8Array, extension: string): AttachmentMediaType | undefined {
  const picture = pictureOf(bytes);
  if (picture !== undefined) return picture;
  if (hasPdfHeader(bytes)) return 'application/pdf';
  if (at(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const verdict = inspectZip(bytes, DEFAULT_EXTRACT_LIMITS);
    if (!verdict.ok) return undefined;
    if (verdict.names.includes('word/document.xml')) return DOCX;
    return verdict.names.includes('xl/workbook.xml') ? XLSX : undefined;
  }
  if (isText(bytes)) return extension === 'csv' ? 'text/csv' : 'text/plain';
  return undefined;
}

export function checkAttachment(rawName: string, bytes: Uint8Array): CheckedAttachment {
  const name = cleanName(rawName);
  if (name === undefined) return { ok: false, reason: 'bad_name' };
  if (bytes.byteLength === 0) return { ok: false, reason: 'empty' };
  if (bytes.byteLength > ATTACHMENT_LIMITS.maxFileBytes) return { ok: false, reason: 'too_large' };
  const extension = name.includes('.') ? (name.split('.').at(-1) ?? '').toLowerCase() : '';
  const mediaType = mediaTypeOf(bytes, extension);
  if (mediaType === undefined || !EXTENSIONS[mediaType].includes(extension)) return { ok: false, reason: 'bad_type' };
  return { ok: true, name, mediaType };
}
