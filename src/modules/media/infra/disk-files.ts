// The file operations of the disk adapters: written whole to a temporary name and renamed into place (a
// reader never sees half a file), read without ever opening a link. A link planted where a file belongs is
// replaced by the rename on a write and answered as "not there" on a read.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { buffer } from 'node:stream/consumers';
import type { StoredStream } from '../application/ports.ts';

const isMissing = (error: unknown): boolean => typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ELOOP');

export async function writeAtomically(file: string, bytes: Uint8Array, options: { readonly sync: boolean }): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o640);
  try {
    await handle.writeFile(bytes);
    if (options.sync) await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

/** The file as a stream with its size; the handle closes when the stream ends or is destroyed. */
export async function readStream(file: string): Promise<StoredStream | undefined> {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    return { stream: handle.createReadStream(), size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readWhole(file: string): Promise<Uint8Array | undefined> {
  const opened = await readStream(file);
  return opened === undefined ? undefined : new Uint8Array(await buffer(opened.stream));
}
