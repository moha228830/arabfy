// A minimal tar writer and reader for the Docker archive API: one ustar file
// entry going in, and a streaming reader (ustar, PAX path/size, GNU long names)
// for what comes out. The reader never buffers a whole entry: the caller sees
// each chunk, so a byte limit can stop a read part-way.

const BLOCK = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

export type TarKind = 'file' | 'dir' | 'symlink' | 'other';

export interface TarEntry {
  /** As stored in the archive, without a leading "./" or a trailing "/". */
  readonly path: string;
  readonly kind: TarKind;
  readonly size: number;
  readonly linkname: string;
}

export type TarItem =
  | { readonly kind: 'entry'; readonly entry: TarEntry }
  | { readonly kind: 'data'; readonly bytes: Uint8Array };

export interface TarFileOptions {
  readonly uid: number;
  readonly gid: number;
  readonly mode: number;
}

function putString(block: Uint8Array, offset: number, length: number, value: Uint8Array): void {
  if (value.byteLength > length) throw new Error('tar field is too long');
  block.set(value, offset);
}

function putOctal(block: Uint8Array, offset: number, length: number, value: number): void {
  const text = value.toString(8).padStart(length - 1, '0');
  if (text.length > length - 1) throw new Error('tar number is too large');
  putString(block, offset, length, encoder.encode(text));
}

/** Splits a long path into the ustar name (100 bytes) and prefix (155 bytes) fields. */
function splitName(path: string): { name: Uint8Array; prefix: Uint8Array } {
  const whole = encoder.encode(path);
  if (whole.byteLength <= 100) return { name: whole, prefix: new Uint8Array(0) };
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== '/') continue;
    const prefix = encoder.encode(path.slice(0, i));
    const name = encoder.encode(path.slice(i + 1));
    if (prefix.byteLength <= 155 && name.byteLength <= 100 && name.byteLength > 0) return { name, prefix };
  }
  throw new Error(`path is too long for a tar header: ${path}`);
}

/** One regular file as a complete tar archive (header, padded data, end marker). */
export function tarFile(path: string, content: Uint8Array, options: TarFileOptions): Uint8Array {
  const header = new Uint8Array(BLOCK);
  const { name, prefix } = splitName(path);
  putString(header, 0, 100, name);
  putOctal(header, 100, 8, options.mode);
  putOctal(header, 108, 8, options.uid);
  putOctal(header, 116, 8, options.gid);
  putOctal(header, 124, 12, content.byteLength);
  putOctal(header, 136, 12, Math.floor(Date.now() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  putString(header, 257, 6, encoder.encode('ustar\0'));
  putString(header, 263, 2, encoder.encode('00'));
  putString(header, 345, 155, prefix);
  let sum = 0;
  for (const byte of header) sum += byte;
  putString(header, 148, 8, encoder.encode(`${sum.toString(8).padStart(6, '0')}\0 `));

  const padded = Math.ceil(content.byteLength / BLOCK) * BLOCK;
  const out = new Uint8Array(BLOCK + padded + BLOCK * 2);
  out.set(header, 0);
  out.set(content, BLOCK);
  return out;
}

class ByteReader {
  private chunks: Uint8Array[] = [];
  private buffered = 0;
  private ended = false;
  private readonly iterator: AsyncIterator<Uint8Array>;

  constructor(source: AsyncIterable<Uint8Array>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  get available(): number {
    return this.buffered;
  }

  /** Buffers at least `count` bytes, or as many as exist. Returns what is buffered. */
  async fill(count: number): Promise<number> {
    while (this.buffered < count && !this.ended) {
      const next = await this.iterator.next();
      if (next.done === true) this.ended = true;
      else if (next.value.byteLength > 0) {
        this.chunks.push(next.value);
        this.buffered += next.value.byteLength;
      }
    }
    return this.buffered;
  }

  take(count: number): Uint8Array {
    const want = Math.min(count, this.buffered);
    const out = new Uint8Array(want);
    let filled = 0;
    while (filled < want) {
      const head = this.chunks[0];
      if (head === undefined) break;
      const piece = Math.min(head.byteLength, want - filled);
      out.set(head.subarray(0, piece), filled);
      filled += piece;
      if (piece === head.byteLength) this.chunks.shift();
      else this.chunks[0] = head.subarray(piece);
    }
    this.buffered -= want;
    return out;
  }

  async close(): Promise<void> {
    await this.iterator.return?.();
  }
}

function cString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end));
}

function parseNumber(bytes: Uint8Array): number {
  const first = bytes[0];
  if (first !== undefined && (first & 0x80) !== 0) {
    // GNU base-256 for sizes above 8 GiB.
    let value = first & 0x7f;
    for (let i = 1; i < bytes.byteLength; i++) value = value * 256 + (bytes[i] ?? 0);
    return value;
  }
  const text = cString(bytes).trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/u.test(text)) throw new Error(`bad tar number "${text}"`);
  return Number.parseInt(text, 8);
}

function kindOf(flag: number): TarKind {
  if (flag === 0x30 || flag === 0 || flag === 0x37) return 'file';
  if (flag === 0x35) return 'dir';
  if (flag === 0x32) return 'symlink';
  return 'other';
}

function parsePax(text: Uint8Array): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < text.byteLength) {
    const space = text.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number.parseInt(decoder.decode(text.subarray(at, space)), 10);
    if (!Number.isInteger(length) || length <= 0 || at + length > text.byteLength) break;
    const record = decoder.decode(text.subarray(space + 1, at + length - 1));
    const eq = record.indexOf('=');
    if (eq > 0) records.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return records;
}

function cleanPath(path: string): string {
  let out = path;
  while (out.startsWith('./')) out = out.slice(2);
  while (out.endsWith('/') && out.length > 1) out = out.slice(0, -1);
  return out;
}

const META_LIMIT = 1024 * 1024;

/**
 * Reads a tar stream. Yields an `entry`, then its `data` chunks, then the next
 * entry. Stopping the iteration early closes the source.
 */
export async function* readTar(source: AsyncIterable<Uint8Array>): AsyncGenerator<TarItem> {
  const reader = new ByteReader(source);
  let pendingPath: string | undefined;
  let pendingLink: string | undefined;
  let pendingSize: number | undefined;
  try {
    for (;;) {
      const got = await reader.fill(BLOCK);
      if (got === 0) return;
      if (got < BLOCK) throw new Error('tar archive is truncated');
      const header = reader.take(BLOCK);
      if (header.every((b) => b === 0)) return;

      const flag = header[156] ?? 0;
      let size = parseNumber(header.subarray(124, 136));
      const prefix = cString(header.subarray(345, 500));
      const name = cString(header.subarray(0, 100));
      let path = prefix === '' ? name : `${prefix}/${name}`;
      let linkname = cString(header.subarray(157, 257));

      const isMeta = flag === 0x78 || flag === 0x67 || flag === 0x4c || flag === 0x4b;
      if (isMeta) {
        if (size > META_LIMIT) throw new Error('tar metadata record is too large');
        const body = new Uint8Array(size);
        let filled = 0;
        while (filled < size) {
          if ((await reader.fill(1)) === 0) throw new Error('tar archive is truncated');
          const piece = reader.take(size - filled);
          body.set(piece, filled);
          filled += piece.byteLength;
        }
        await skipPadding(reader, size);
        if (flag === 0x78) {
          const records = parsePax(body);
          pendingPath = records.get('path') ?? pendingPath;
          pendingLink = records.get('linkpath') ?? pendingLink;
          const paxSize = records.get('size');
          if (paxSize !== undefined) pendingSize = Number.parseInt(paxSize, 10);
        } else if (flag === 0x4c) pendingPath = cString(body);
        else if (flag === 0x4b) pendingLink = cString(body);
        continue;
      }

      if (pendingPath !== undefined) path = pendingPath;
      if (pendingLink !== undefined) linkname = pendingLink;
      if (pendingSize !== undefined) size = pendingSize;
      pendingPath = undefined;
      pendingLink = undefined;
      pendingSize = undefined;

      const kind = kindOf(flag);
      yield { kind: 'entry', entry: { path: cleanPath(path), kind, size, linkname } };
      let remaining = size;
      while (remaining > 0) {
        if ((await reader.fill(1)) === 0) throw new Error('tar archive is truncated');
        const piece = reader.take(remaining);
        remaining -= piece.byteLength;
        yield { kind: 'data', bytes: piece };
      }
      await skipPadding(reader, size);
    }
  } finally {
    await reader.close();
  }
}

async function skipPadding(reader: ByteReader, size: number): Promise<void> {
  const pad = (BLOCK - (size % BLOCK)) % BLOCK;
  if (pad === 0) return;
  if ((await reader.fill(pad)) < pad) throw new Error('tar archive is truncated');
  reader.take(pad);
}
