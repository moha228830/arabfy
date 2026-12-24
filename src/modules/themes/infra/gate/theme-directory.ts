// Reading a theme from a directory into a GateInput: text files as strings,
// binaries by size and sniffed type, symbolic links by name. Links are listed,
// never followed, so a link out of the directory cannot pull anything in.
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BinarySniff, GateInput } from '../../application/gate/types.ts';
import { sniffBinary } from '../../domain/binary-sniff.ts';
import { LIMITS } from '../../domain/contract.ts';
import { binaryContentType } from '../../domain/theme-binaries.ts';
import { extensionOf } from './problem.ts';

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.liquid', '.json', '.css', '.js', '.html', '.txt', '.md']);

export { sniffBinary };

/** Under assets/, a type that is served, and small enough for theme_binaries (0038): the gate refuses the rest by its own checks. */
function isStorable(path: string, bytes: Uint8Array): boolean {
  return path.startsWith('assets/') && binaryContentType(path) !== undefined && bytes.byteLength <= LIMITS.imageFileBytes;
}

export async function readThemeDirectory(root: string, extra: { readonly extraTemplates?: readonly string[] } = {}): Promise<GateInput> {
  const files: Record<string, string> = {};
  const binaries: Record<string, { bytes: number; sniff: BinarySniff }> = {};
  const binaryContents: Record<string, Uint8Array> = {};
  const symlinks: string[] = [];
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      // `presets/` at the root is the platform's data about a ready theme (PRESET_DIR), never a part of a theme.
      if (prefix === '' && entry.name === 'presets') continue;
      const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const full = join(directory, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) symlinks.push(path);
      else if (info.isDirectory()) await walk(full, path);
      else if (TEXT_EXTENSIONS.has(extensionOf(path))) files[path] = await readFile(full, 'utf8');
      else {
        const bytes = await readFile(full);
        binaries[path] = { bytes: bytes.byteLength, sniff: sniffBinary(bytes) };
        // Only what a version may store: a stray file (a .DS_Store, an .svg) stays in `binaries`, where the gate refuses it, and never reaches the database.
        if (isStorable(path, bytes)) binaryContents[path] = bytes;
      }
    }
  }
  await walk(root, '');
  return { files, binaries, binaryContents, symlinks, extraTemplates: extra.extraTemplates ?? [] };
}
