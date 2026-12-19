// Reading a theme from a directory into a GateInput: text files as strings,
// binaries by size and sniffed type, symbolic links by name. Links are listed,
// never followed, so a link out of the directory cannot pull anything in.
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BinarySniff, GateInput } from '../../application/gate/types.ts';
import { extensionOf } from './problem.ts';

const TEXT_EXTENSIONS = new Set(['.liquid', '.json', '.css', '.js', '.html', '.txt', '.md']);

/** What the first bytes say a file is, whatever its name says. */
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

export async function readThemeDirectory(root: string, extra: { readonly extraTemplates?: readonly string[] } = {}): Promise<GateInput> {
  const files: Record<string, string> = {};
  const binaries: Record<string, { bytes: number; sniff: BinarySniff }> = {};
  const symlinks: string[] = [];
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const full = join(directory, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) symlinks.push(path);
      else if (info.isDirectory()) await walk(full, path);
      else if (TEXT_EXTENSIONS.has(extensionOf(path))) files[path] = await readFile(full, 'utf8');
      else {
        const bytes = await readFile(full);
        binaries[path] = { bytes: bytes.byteLength, sniff: sniffBinary(bytes) };
      }
    }
  }
  await walk(root, '');
  return { files, binaries, symlinks, extraTemplates: extra.extraTemplates ?? [] };
}
