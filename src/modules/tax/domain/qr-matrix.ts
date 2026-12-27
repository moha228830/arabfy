// A QR Code (model 2) encoder for one thing: a short byte-mode text at error correction level M, versions 1 to 15 (31 when a caller asks for more room), so the printed
// invoice carries its code without any outside service (spec 18.8). Follows ISO/IEC 18004: the codewords are split into blocks,
// each gets Reed-Solomon check bytes over GF(256), the blocks are interleaved and placed in the zigzag, and the best of eight
// masks (the lowest penalty) is applied with its format information.
import { AppError } from '../../../kernel/errors.ts';

/** What the invoice's own five-tag code may take (a short text); the phase-2 code of a signed document asks for more (spec 18.9). */
const MAX_VERSION = 15;
/** The largest version the tables below reach. */
export const LARGEST_VERSION = 31;
// Level M, by version (index 0 is unused): check codewords per block, and the number of blocks.
const ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28] as const;
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31] as const;
const FORMAT_LEVEL_M = 0;

export interface QrMatrix {
  readonly size: number;
  readonly version: number;
  readonly mask: number;
  /** `modules[y][x]` is true for a dark module. */
  readonly modules: readonly (readonly boolean[])[];
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new AppError('internal', 'tax.qr_index');
  return item;
}

function alignPositions(version: number): readonly number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
  const out = [6];
  for (let pos = version * 4 + 10; out.length < count; pos -= step) out.splice(1, 0, pos);
  return out;
}

function rawModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const count = Math.floor(version / 7) + 2;
    result -= (25 * count - 10) * count - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

/** The blocks of a version: how many, the check bytes of each, and the codewords in all. */
export const layoutOf = (version: number): { readonly blocks: number; readonly degree: number; readonly raw: number } => ({ blocks: at(BLOCKS, version), degree: at(ECC_PER_BLOCK, version), raw: Math.floor(rawModules(version) / 8) });

const rawCodewords = (version: number): number => Math.floor(rawModules(version) / 8);
const dataCodewords = (version: number): number => rawCodewords(version) - at(ECC_PER_BLOCK, version) * at(BLOCKS, version);

// GF(256) with the polynomial 0x11D.
const EXP: number[] = [];
const LOG: number[] = Array.from({ length: 256 }, () => 0);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP.push(x);
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
}
const multiply = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : at(EXP, (at(LOG, a) + at(LOG, b)) % 255));

function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = Array.from({ length: poly.length + 1 }, () => 0);
    poly.forEach((coefficient, j) => {
      next[j] = (next[j] ?? 0) ^ coefficient;
      next[j + 1] = (next[j + 1] ?? 0) ^ multiply(coefficient, at(EXP, i));
    });
    poly = next;
  }
  return poly;
}

/** The Reed-Solomon check bytes of one block of data bytes. */
export function checkBytes(data: readonly number[], degree: number): number[] {
  const gen = generator(degree);
  const rest = Array.from({ length: degree }, () => 0);
  for (const byte of data) {
    const factor = byte ^ (rest.shift() ?? 0);
    rest.push(0);
    for (let i = 0; i < degree; i += 1) rest[i] = (rest[i] ?? 0) ^ multiply(at(gen, i + 1), factor);
  }
  return rest;
}

function dataBits(bytes: Buffer, version: number): number[] {
  const bits: number[] = [];
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const capacity = dataCodewords(version) * 8;
  put(0, Math.min(4, capacity - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
  return bits;
}

/** The final sequence of codewords: data blocks and their check bytes, interleaved. */
export function codewordsOf(text: Buffer, version: number): number[] {
  const bits = dataBits(text, version);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));
  const blocks = at(BLOCKS, version);
  const degree = at(ECC_PER_BLOCK, version);
  const raw = rawCodewords(version);
  const shortBlocks = blocks - (raw % blocks);
  const shortLength = Math.floor(raw / blocks) - degree;
  const parts: { readonly data: number[]; readonly check: number[] }[] = [];
  let k = 0;
  for (let i = 0; i < blocks; i += 1) {
    const length = shortLength + (i < shortBlocks ? 0 : 1);
    const block = data.slice(k, k + length);
    k += length;
    parts.push({ data: block, check: checkBytes(block, degree) });
  }
  const out: number[] = [];
  for (let i = 0; i <= shortLength; i += 1) {
    parts.forEach((p, j) => {
      if (i !== shortLength || j >= shortBlocks) out.push(at(p.data, i));
    });
  }
  for (let i = 0; i < degree; i += 1) for (const p of parts) out.push(at(p.check, i));
  return out;
}

class Grid {
  readonly size: number;
  readonly dark: boolean[][];
  readonly fixed: boolean[][];
  readonly version: number;
  constructor(version: number) {
    this.version = version;
    this.size = version * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => Array.from({ length: this.size }, () => false));
    this.fixed = Array.from({ length: this.size }, () => Array.from({ length: this.size }, () => false));
  }
  set(x: number, y: number, value: boolean, fixed = true): void {
    const row = this.dark[y];
    const lock = this.fixed[y];
    if (row === undefined || lock === undefined || x < 0 || x >= this.size) return;
    row[x] = value;
    if (fixed) lock[x] = true;
  }
  get(x: number, y: number): boolean {
    return this.dark[y]?.[x] ?? false;
  }
  isFixed(x: number, y: number): boolean {
    return this.fixed[y]?.[x] ?? false;
  }
}

function drawFunctionPatterns(g: Grid): void {
  const n = g.size;
  for (let i = 0; i < n; i += 1) {
    g.set(6, i, i % 2 === 0);
    g.set(i, 6, i % 2 === 0);
  }
  const finder = (cx: number, cy: number): void => {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        g.set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(n - 4, 3);
  finder(3, n - 4);
  const marks = alignPositions(g.version);
  marks.forEach((cx, i) => {
    marks.forEach((cy, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === marks.length - 1) || (i === marks.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) g.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    });
  });
  drawFormat(g, 0);
  drawVersion(g);
}

function drawFormat(g: Grid, mask: number): void {
  const n = g.size;
  const data = (FORMAT_LEVEL_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i += 1) g.set(8, i, bit(i));
  g.set(8, 7, bit(6));
  g.set(8, 8, bit(7));
  g.set(7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) g.set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) g.set(n - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) g.set(8, n - 15 + i, bit(i));
  g.set(8, n - 8, true);
}

function drawVersion(g: Grid): void {
  if (g.version < 7) return;
  let rem = g.version;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  const bits = (g.version << 12) | rem;
  for (let i = 0; i < 18; i += 1) {
    const value = ((bits >>> i) & 1) !== 0;
    const a = g.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    g.set(a, b, value);
    g.set(b, a, value);
  }
}

/** The modules the codewords fill, in the order they are placed: two-column strips from the right, up and down, skipping column 6. */
export function dataOrder(version: number): readonly (readonly [number, number])[] {
  const g = new Grid(version);
  drawFunctionPatterns(g);
  const out: [number, number][] = [];
  for (let right = g.size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < g.size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const y = upward ? g.size - 1 - vert : vert;
        if (!g.isFixed(x, y)) out.push([x, y]);
      }
    }
  }
  return out;
}

export const maskTest = (mask: number, x: number, y: number): boolean => {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
};

function penalty(g: Grid): number {
  const n = g.size;
  let score = 0;
  const runs = (get: (i: number, j: number) => boolean): void => {
    for (let i = 0; i < n; i += 1) {
      let run = 1;
      for (let j = 1; j < n; j += 1) {
        if (get(i, j) === get(i, j - 1)) {
          run += 1;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
  };
  runs((i, j) => g.get(j, i));
  runs((i, j) => g.get(i, j));
  for (let y = 0; y < n - 1; y += 1) for (let x = 0; x < n - 1; x += 1) {
    const c = g.get(x, y);
    if (c === g.get(x + 1, y) && c === g.get(x, y + 1) && c === g.get(x + 1, y + 1)) score += 3;
  }
  const pattern = [true, false, true, true, true, false, true, false, false, false, false];
  const finderLike = (get: (i: number, j: number) => boolean): void => {
    for (let i = 0; i < n; i += 1) for (let j = 0; j + 11 <= n; j += 1) {
      const forward = pattern.every((p, k) => get(i, j + k) === p);
      const backward = pattern.every((p, k) => get(i, j + 10 - k) === p);
      if (forward) score += 40;
      if (backward) score += 40;
    }
  };
  finderLike((i, j) => g.get(j, i));
  finderLike((i, j) => g.get(i, j));
  let darkCount = 0;
  for (const row of g.dark) for (const cell of row) if (cell) darkCount += 1;
  const percent = (darkCount * 100) / (n * n);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;
  return score;
}

/** The bits before the data: the mode (4) and the length field (8 up to version 9, 16 after). */
const modeOverhead = (version: number): number => 4 + (version < 10 ? 8 : 16);

/** The code for this text, or the refusal when it is too long for version 15 at level M. */
export function encodeQr(text: string, maxVersion = MAX_VERSION): QrMatrix {
  const largest = Math.min(maxVersion, LARGEST_VERSION);
  const bytes = Buffer.from(text, 'utf8');
  let version = 1;
  while (version <= largest && dataCodewords(version) * 8 < modeOverhead(version) + bytes.length * 8) version += 1;
  if (version > largest) throw new AppError('invalid', 'tax.qr_too_long');
  const words = codewordsOf(bytes, version);
  const order = dataOrder(version);
  let best: { readonly grid: Grid; readonly mask: number } | undefined;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const g = new Grid(version);
    drawFunctionPatterns(g);
    order.forEach(([x, y], i) => {
      const word = words[i >>> 3];
      const bit = word === undefined ? false : ((word >>> (7 - (i & 7))) & 1) !== 0;
      g.set(x, y, bit !== maskTest(mask, x, y), false);
    });
    drawFormat(g, mask);
    const score = penalty(g);
    if (score < bestScore) {
      bestScore = score;
      best = { grid: g, mask };
    }
  }
  if (best === undefined) throw new AppError('internal', 'tax.qr_index');
  return { size: best.grid.size, version, mask: best.mask, modules: best.grid.dark };
}

/** The code as one inline SVG (dark modules as one path), with the quiet zone of four modules. */
export function qrSvg(text: string, pixels = 160, maxVersion = MAX_VERSION): string {
  const m = encodeQr(text, maxVersion);
  const quiet = 4;
  const side = m.size + quiet * 2;
  let path = '';
  m.modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${pixels}" height="${pixels}" shape-rendering="crispEdges" role="img"><rect width="${side}" height="${side}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}
