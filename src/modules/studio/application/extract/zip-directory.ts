// The zip central directory, read without inflating a byte (spec §12.5). A zip
// bomb states its own sizes in the directory, so the limits that matter can be
// checked from a few kilobytes at the end of the file, before any workshop
// starts. The workshop checks again while it inflates, in case the directory lies.
import type { ExtractLimits } from './types.ts';

export type ZipVerdict =
  | { readonly ok: true; readonly names: readonly string[] }
  | { readonly ok: false; readonly reason: 'zip_bomb' | 'unreadable' };

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;

function findEnd(view: DataView): number {
  const from = view.byteLength - EOCD_MIN;
  const to = Math.max(0, from - MAX_COMMENT);
  for (let at = from; at >= to; at--) {
    if (view.getUint32(at, true) === EOCD) return at;
  }
  return -1;
}

export function inspectZip(bytes: Uint8Array, limits: ExtractLimits): ZipVerdict {
  if (bytes.byteLength < EOCD_MIN) return { ok: false, reason: 'unreadable' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEnd(view);
  if (end < 0) return { ok: false, reason: 'unreadable' };
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryAt = view.getUint32(end + 16, true);
  // 0xffff entries or 0xffffffff sizes mean zip64: far beyond any menu, and not read.
  if (count === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff) return { ok: false, reason: 'zip_bomb' };
  if (count > limits.maxEntries) return { ok: false, reason: 'zip_bomb' };
  if (directoryAt + directorySize > end) return { ok: false, reason: 'unreadable' };

  const decoder = new TextDecoder('utf-8', { fatal: false });
  const names: string[] = [];
  let at = directoryAt;
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL) return { ok: false, reason: 'unreadable' };
    const flags = view.getUint16(at + 8, true);
    const stored = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    if (at + 46 + nameLength > end) return { ok: false, reason: 'unreadable' };
    if (stored === 0xffffffff || size === 0xffffffff) return { ok: false, reason: 'zip_bomb' };
    if ((flags & 1) !== 0) return { ok: false, reason: 'unreadable' };
    if (size > limits.maxEntryUncompressedBytes) return { ok: false, reason: 'zip_bomb' };
    if (size > limits.ratioFloorBytes && size > Math.max(stored, 1) * limits.maxEntryRatio) return { ok: false, reason: 'zip_bomb' };
    total += size;
    if (total > limits.maxTotalUncompressedBytes) return { ok: false, reason: 'zip_bomb' };
    names.push(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return { ok: true, names };
}
