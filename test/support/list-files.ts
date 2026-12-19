// Every file below a directory, absolute paths with forward slashes.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export async function listFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFilesRecursive(path)));
    else out.push(path.split('\\').join('/'));
  }
  return out;
}
