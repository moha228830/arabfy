// The platform's base theme, read from its folder as text files (spec 11.1).
// Only the contract's folders and text extensions are taken, and a link is
// never followed: this is what a store without a theme starts from.
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { THEME_FOLDERS, type ThemeSource } from '../../../themes/index.ts';

const TEXT: ReadonlySet<string> = new Set(['.liquid', '.json', '.css', '.js']);

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot);
}

export async function readBaseTheme(root: string): Promise<ThemeSource> {
  const files: Record<string, string> = {};
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      const full = join(directory, entry.name);
      const info = await lstat(full);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) await walk(full, path);
      else if (prefix !== '' && Object.hasOwn(THEME_FOLDERS, path.split('/')[0] ?? '') && TEXT.has(extensionOf(entry.name))) {
        files[path] = await readFile(full, 'utf8');
      }
    }
  }
  await walk(root, '');
  return files;
}

/** Reads once and keeps the answer: the base theme does not change while the program runs. */
export function cachedBaseTheme(root: string): () => Promise<ThemeSource> {
  let loaded: Promise<ThemeSource> | undefined;
  return () => {
    loaded ??= readBaseTheme(root);
    return loaded;
  };
}
