// The copies of a picture, with fakes for the encoder and the cache so that
// what is counted is the work: a copy is made once per (store, hash, width,
// format), two requests at the same moment make it once, a burst of different
// copies never runs more than the limit at once, and the cache never fails a
// request.
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, expect, it } from 'vitest';
import type { DerivativeKey, DerivativeStore, ImageProcessor, StoredStream } from '../../src/modules/media/application/ports.ts';
import { createVariants, type VariantSource } from '../../src/modules/media/application/variants.ts';

const STORE = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const SHA = 'a'.repeat(64);
/** The bytes of an answered copy (or undefined), read from its stream. */
const bytesOf = async (answer: Promise<StoredStream | undefined>): Promise<Uint8Array | undefined> => {
  const opened = await answer;
  return opened === undefined ? undefined : new Uint8Array(await buffer(opened.stream));
};
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

class MemoryStore implements DerivativeStore {
  readonly files = new Map<string, Uint8Array>();
  failGet = false;
  failPut = false;
  discarded: string[] = [];
  private static name(k: DerivativeKey): string {
    return `${k.storeId}/${k.sha256}/${k.width}.${k.contentType}`;
  }
  stream(k: DerivativeKey): Promise<StoredStream | undefined> {
    if (this.failGet) return Promise.reject(new Error('EIO'));
    const bytes = this.files.get(MemoryStore.name(k));
    return Promise.resolve(bytes === undefined ? undefined : { stream: Readable.from([Buffer.from(bytes)]), size: bytes.byteLength });
  }
  deletePrefix(): Promise<void> {
    return Promise.resolve();
  }
  put(k: DerivativeKey, bytes: Uint8Array): Promise<void> {
    if (this.failPut) return Promise.reject(new Error('ENOSPC'));
    this.files.set(MemoryStore.name(k), bytes);
    return Promise.resolve();
  }
  discard(storeId: string, sha256: string): Promise<void> {
    this.discarded.push(`${storeId}/${sha256}`);
    return Promise.resolve();
  }
}

interface Encoder extends ImageProcessor {
  calls: number[];
  running: number;
  peak: number;
  release(): void;
}

/** An encoder that answers when told to, remembering how many ran together. */
function encoder(): Encoder {
  const waiting: (() => void)[] = [];
  const self: Encoder = {
    calls: [],
    running: 0,
    peak: 0,
    release: () => waiting.splice(0).forEach((go) => go()),
    clean: () => Promise.reject(new Error('not used')),
    async resize(_bytes, _type, width) {
      self.calls.push(width);
      self.running += 1;
      self.peak = Math.max(self.peak, self.running);
      await new Promise<void>((resolve) => waiting.push(resolve));
      self.running -= 1;
      return new Uint8Array([width & 255, width >> 8]);
    },
  };
  return self;
}

const source = (width: number, overrides: Partial<VariantSource> = {}): VariantSource => ({
  storeId: STORE,
  sha256: SHA,
  contentType: 'image/jpeg',
  width,
  original: () => Promise.resolve(new Uint8Array([1, 2, 3])),
  ...overrides,
});

describe('a copy is made once and kept', () => {
  it('computes on the first request, reads the cache on the second', async () => {
    const images = encoder();
    const store = new MemoryStore();
    const variants = createVariants({ images, store, concurrent: 2, queue: 8 });
    const first = variants.get(source(320));
    await tick();
    images.release();
    expect(await bytesOf(first)).toEqual(new Uint8Array([64, 1]));
    expect(await bytesOf(variants.get(source(320)))).toEqual(new Uint8Array([64, 1]));
    expect(images.calls).toEqual([320]);
    expect([...store.files.keys()]).toEqual([`${STORE}/${SHA}/320.image/jpeg`]);
  });

  it('keeps a copy per width and per format', async () => {
    const images = encoder();
    const store = new MemoryStore();
    const variants = createVariants({ images, store, concurrent: 4, queue: 8 });
    const all = [variants.get(source(160)), variants.get(source(320)), variants.get(source(320, { contentType: 'image/png' }))];
    await tick();
    images.release();
    await Promise.all(all);
    expect(images.calls.toSorted((a, b) => a - b)).toEqual([160, 320, 320]);
    expect(store.files.size).toBe(3);
  });

  it('shares one computation among requests made at the same moment', async () => {
    const images = encoder();
    const variants = createVariants({ images, store: new MemoryStore(), concurrent: 2, queue: 8 });
    let loads = 0;
    const original = (): Promise<Uint8Array> => {
      loads += 1;
      return Promise.resolve(new Uint8Array([9]));
    };
    const calls = Array.from({ length: 12 }, () => variants.get(source(480, { original })));
    await tick();
    images.release();
    const results = await Promise.all(calls.map(bytesOf));
    expect(images.calls).toEqual([480]);
    expect(loads).toBe(1);
    for (const result of results) expect(result).toEqual(new Uint8Array([224, 1]));
  });

  it('is the original that is gone: nothing to make a copy of', async () => {
    const images = encoder();
    const variants = createVariants({ images, store: new MemoryStore(), concurrent: 1, queue: 1 });
    expect(await variants.get(source(320, { original: () => Promise.resolve(undefined) }))).toBeUndefined();
    expect(images.calls).toEqual([]);
  });
});

describe('a burst cannot starve the server', () => {
  it('never runs more copies at once than the limit, and makes them all', async () => {
    const images = encoder();
    const variants = createVariants({ images, store: new MemoryStore(), concurrent: 2, queue: 20 });
    const widths = [160, 320, 480, 640, 800, 1080, 1280, 1600, 2048];
    const calls = widths.map((w) => variants.get(source(w)));
    for (let i = 0; i < widths.length + 2; i += 1) {
      await tick();
      images.release();
    }
    await Promise.all(calls);
    expect(images.peak).toBe(2);
    expect(images.calls.toSorted((a, b) => a - b)).toEqual(widths);
  });

  it('answers "busy" when too many different copies wait, and the ones in line still finish', async () => {
    const images = encoder();
    const variants = createVariants({ images, store: new MemoryStore(), concurrent: 1, queue: 2 });
    const line = [160, 320, 480].map((w) => variants.get(source(w)));
    await tick();
    await expect(variants.get(source(640))).rejects.toMatchObject({ kind: 'unavailable', code: 'media.busy' });
    for (let i = 0; i < 4; i += 1) {
      images.release();
      await tick();
    }
    expect((await Promise.all(line)).every((opened) => opened !== undefined)).toBe(true);
  });
});

describe('the cache never fails a request', () => {
  it('computes anyway when the cache cannot be read', async () => {
    const images = encoder();
    const store = new MemoryStore();
    store.failGet = true;
    const variants = createVariants({ images, store, concurrent: 1, queue: 1 });
    const result = variants.get(source(320));
    await tick();
    images.release();
    expect(await bytesOf(result)).toEqual(new Uint8Array([64, 1]));
  });

  it('answers the copy even when it cannot be written', async () => {
    const images = encoder();
    const store = new MemoryStore();
    store.failPut = true;
    const variants = createVariants({ images, store, concurrent: 1, queue: 1 });
    const result = variants.get(source(320));
    await tick();
    images.release();
    expect(await bytesOf(result)).toEqual(new Uint8Array([64, 1]));
  });

  it('fails the request when the picture cannot be encoded, and tries again next time', async () => {
    let attempts = 0;
    const images: ImageProcessor = {
      clean: () => Promise.reject(new Error('not used')),
      resize: () => {
        attempts += 1;
        return attempts === 1 ? Promise.reject(new Error('corrupt')) : Promise.resolve(new Uint8Array([7]));
      },
    };
    const variants = createVariants({ images, store: new MemoryStore(), concurrent: 1, queue: 1 });
    await expect(variants.get(source(320))).rejects.toThrow('corrupt');
    expect(await bytesOf(variants.get(source(320)))).toEqual(new Uint8Array([7]));
  });
});
