// What the first bytes of a binary file say it is, whatever its name says (spec 11.5 b1). It lives in the domain
// because every copy of a stored version needs it: the gate's input describes each binary by size and sniffed type.
import type { ThemeBinaries } from './theme-binaries.ts';

export type BinarySniff = 'png' | 'jpeg' | 'webp' | 'avif' | 'woff2' | 'svg' | 'unknown';

export interface BinaryFile {
  readonly bytes: number;
  readonly sniff: BinarySniff;
}

export function sniffBinary(bytes: Uint8Array): BinarySniff {
  const head = (n: number): string => Buffer.from(bytes.subarray(0, n)).toString('latin1');
  if (head(8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (head(4) === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP') return 'webp';
  if (Buffer.from(bytes.subarray(4, 12)).toString('latin1') === 'ftypavif') return 'avif';
  if (head(4) === 'wOF2') return 'woff2';
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(Buffer.from(bytes.subarray(0, 512)).toString('utf8'))) return 'svg';
  return 'unknown';
}

/** The gate's description of stored binaries: each one by size and sniffed type. */
export function describeBinaries(contents: ThemeBinaries): Readonly<Record<string, BinaryFile>> {
  return Object.fromEntries(Object.entries(contents).map(([path, bytes]) => [path, { bytes: bytes.byteLength, sniff: sniffBinary(bytes) }]));
}
