// AVIF is an ISO box file: its pictures' sizes are `ispe` boxes inside
// meta > iprp > ipco. Boxes are walked with every length checked against the
// parent, so a box that claims more than the file holds ends the walk.
import type { Size } from './readers.ts';

interface Box {
  readonly type: string;
  readonly start: number;
  readonly end: number;
}

function boxes(bytes: Uint8Array, from: number, to: number): Box[] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const found: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = v.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      const big = v.getBigUint64(at + 8);
      if (big > BigInt(to)) break;
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) break;
    found.push({ type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)), start: at + header, end: at + size });
    at += size;
  }
  return found;
}

/** Brands that say the file is an AVIF image: the major brand or any compatible one. */
export function isAvif(bytes: Uint8Array): boolean {
  if (bytes.length < 16 || String.fromCharCode(...bytes.subarray(4, 8)) !== 'ftyp') return false;
  const ftyp = boxes(bytes, 0, bytes.length)[0];
  if (ftyp === undefined || ftyp.type !== 'ftyp') return false;
  const brands: string[] = [String.fromCharCode(...bytes.subarray(ftyp.start, ftyp.start + 4))];
  for (let at = ftyp.start + 8; at + 4 <= ftyp.end; at += 4) brands.push(String.fromCharCode(...bytes.subarray(at, at + 4)));
  return brands.includes('avif') || brands.includes('avis');
}

/** The largest picture the file declares: a file may hold tiles and thumbnails, and the limits judge the biggest. */
export function avifSize(bytes: Uint8Array): Size | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const meta = boxes(bytes, 0, bytes.length).find((b) => b.type === 'meta');
  if (meta === undefined) return undefined;
  // `meta` is a full box: four bytes of version and flags come before its children.
  const iprp = boxes(bytes, meta.start + 4, meta.end).find((b) => b.type === 'iprp');
  if (iprp === undefined) return undefined;
  const ipco = boxes(bytes, iprp.start, iprp.end).find((b) => b.type === 'ipco');
  if (ipco === undefined) return undefined;
  let best: Size | undefined;
  for (const box of boxes(bytes, ipco.start, ipco.end)) {
    if (box.type !== 'ispe' || box.end - box.start < 12) continue;
    const width = v.getUint32(box.start + 4);
    const height = v.getUint32(box.start + 8);
    if (width === 0 || height === 0) continue;
    if (best === undefined || width * height > best.width * best.height) best = { width, height };
  }
  return best;
}
