// Recursive file listing shared by the gates. Skips node_modules and dot folders.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function listFiles(dir: string, extensions: readonly string[]): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await listFiles(abs, extensions)));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      found.push(abs);
    }
  }
  return found.toSorted();
}
