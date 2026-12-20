// The local-disk blob store: keyed by store and content hash, atomic, and shut
// to every key that is not exactly that shape. No path a user typed can reach
// the filesystem (SEC-4).
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDiskBlobStore } from '../../src/modules/media/infra/disk-blob-store.ts';

const STORE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SHA = 'ab'.repeat(32);
const KEY = `${STORE}/${SHA}`;
let dir: string;
let outside: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'arabfy-blobs-'));
  outside = await mkdtemp(join(tmpdir(), 'arabfy-outside-'));
});
afterEach(async () => {
  await Promise.all([rm(dir, { recursive: true, force: true }), rm(outside, { recursive: true, force: true })]);
});

describe('the disk blob store', () => {
  it('keeps bytes under the store and the hash, and gives them back', async () => {
    const blobs = createDiskBlobStore(dir);
    await blobs.put(KEY, new Uint8Array([1, 2, 3]));
    expect(Array.from((await blobs.get(KEY)) ?? [])).toEqual([1, 2, 3]);
    expect(Array.from(await readFile(join(dir, STORE, SHA)))).toEqual([1, 2, 3]);
  });

  it('answers nothing for a key it does not hold', async () => {
    expect(await createDiskBlobStore(dir).get(KEY)).toBeUndefined();
  });

  it('putting the same key twice keeps one file and leaves no temporary file behind', async () => {
    const blobs = createDiskBlobStore(dir);
    await blobs.put(KEY, new Uint8Array([9, 9]));
    await blobs.put(KEY, new Uint8Array([9, 9]));
    expect(await readdir(join(dir, STORE))).toEqual([SHA]);
  });

  it('puts a file back that was lost', async () => {
    const blobs = createDiskBlobStore(dir);
    await blobs.put(KEY, new Uint8Array([4]));
    await blobs.delete(KEY);
    expect(await blobs.get(KEY)).toBeUndefined();
    await blobs.put(KEY, new Uint8Array([4]));
    expect(Array.from((await blobs.get(KEY)) ?? [])).toEqual([4]);
  });

  it('deleting a key that is not there is not an error', async () => {
    await expect(createDiskBlobStore(dir).delete(KEY)).resolves.toBeUndefined();
  });

  it.each([
    '../x',
    `${STORE}/../${SHA}`,
    `${STORE}/${SHA}/extra`,
    `/${STORE}/${SHA}`,
    `${STORE}/${SHA.toUpperCase()}`,
    `${STORE}/${SHA.slice(1)}`,
    `${STORE.toUpperCase()}/${SHA}`,
    `${STORE}\\${SHA}`,
    `${STORE}/${SHA}\0`,
    `..%2F..%2Fetc/passwd`,
    '',
    SHA,
    `${STORE}/.${SHA.slice(1)}`,
  ])('refuses the key %j on every call', async (key) => {
    const blobs = createDiskBlobStore(dir);
    await expect(blobs.put(key, new Uint8Array([1]))).rejects.toThrow('media.blob_key_invalid');
    await expect(blobs.get(key)).rejects.toThrow('media.blob_key_invalid');
    await expect(blobs.delete(key)).rejects.toThrow('media.blob_key_invalid');
    expect(await readdir(dir)).toEqual([]);
  });

  it('does not follow a link planted in the store folder out of the root', async () => {
    await writeFile(join(outside, 'secret'), 'secret');
    await mkdir(join(dir, STORE));
    await symlink(join(outside, 'secret'), join(dir, STORE, SHA));
    const blobs = createDiskBlobStore(dir);
    expect(await blobs.get(KEY)).toBeUndefined();
    await blobs.put(KEY, new Uint8Array([7]));
    expect(await readFile(join(outside, 'secret'), 'utf8')).toBe('secret');
    await blobs.delete(KEY);
    expect(await readFile(join(outside, 'secret'), 'utf8')).toBe('secret');
  });
});
