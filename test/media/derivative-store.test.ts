// The copies kept on disk: where they go, and that nothing a caller typed
// becomes a path.
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buffer } from 'node:stream/consumers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDiskDerivatives } from '../../src/modules/media/infra/disk-derivatives.ts';

const STORE = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const OTHER = '0190a1b2-c3d4-7e5f-8a6b-000000000000';
const SHA = 'b'.repeat(64);
let root: string;
const read = async (store: ReturnType<typeof createDiskDerivatives>, key: Parameters<typeof store.stream>[0]): Promise<Uint8Array | undefined> => {
  const opened = await store.stream(key);
  return opened === undefined ? undefined : new Uint8Array(await buffer(opened.stream));
};
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'arabfy-derived-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('the disk store of copies', () => {
  it('keeps a copy at <store>/<hash>/<width>.<ext> and reads it back', async () => {
    const store = createDiskDerivatives(root);
    const key = { storeId: STORE, sha256: SHA, width: 320, contentType: 'image/webp' } as const;
    expect(await read(store, key)).toBeUndefined();
    await store.put(key, new Uint8Array([1, 2, 3]));
    expect(Array.from((await read(store, key)) ?? [])).toEqual([1, 2, 3]);
    expect(await readdir(join(root, STORE, SHA))).toEqual(['320.webp']);
  });

  it('keeps nothing half written, and a width and a format each have their own file', async () => {
    const store = createDiskDerivatives(root);
    await store.put({ storeId: STORE, sha256: SHA, width: 160, contentType: 'image/jpeg' }, new Uint8Array([9]));
    await store.put({ storeId: STORE, sha256: SHA, width: 160, contentType: 'image/png' }, new Uint8Array([8]));
    expect((await readdir(join(root, STORE, SHA))).toSorted()).toEqual(['160.jpg', '160.png', '320.webp']);
  });

  it('discards every copy of one picture of one store, and only those', async () => {
    const store = createDiskDerivatives(root);
    await store.put({ storeId: OTHER, sha256: SHA, width: 160, contentType: 'image/jpeg' }, new Uint8Array([5]));
    await store.discard(STORE, SHA);
    await expect(readdir(join(root, STORE, SHA))).rejects.toThrow();
    expect(await readdir(join(root, OTHER, SHA))).toEqual(['160.jpg']);
    await store.discard(STORE, SHA); // already gone: not an error
  });

  it('refuses a key that is not exactly ids, a hash and an allowed width', async () => {
    const store = createDiskDerivatives(root);
    const good = { storeId: STORE, sha256: SHA, width: 320, contentType: 'image/jpeg' } as const;
    for (const bad of [{ ...good, storeId: '../x' }, { ...good, sha256: '../../etc' }, { ...good, width: 0 }, { ...good, width: 1.5 }, { ...good, width: 99999 }]) {
      await expect(store.put(bad, new Uint8Array([1]))).rejects.toThrow();
      await expect(store.stream(bad)).rejects.toThrow();
    }
    await expect(store.discard('../x', SHA)).rejects.toThrow();
  });

  it('never reads or writes through a link', async () => {
    const store = createDiskDerivatives(root);
    const secret = join(root, 'secret.txt');
    await writeFile(secret, 'secret');
    const folder = join(root, STORE, 'c'.repeat(64));
    await store.put({ storeId: STORE, sha256: 'c'.repeat(64), width: 160, contentType: 'image/jpeg' }, new Uint8Array([1]));
    await rm(join(folder, '160.jpg'));
    await symlink(secret, join(folder, '160.jpg'));
    expect(await read(store, { storeId: STORE, sha256: 'c'.repeat(64), width: 160, contentType: 'image/jpeg' })).toBeUndefined();
  });
});
