// Resizing on the media host (spec 4.2): `?width=` and `?height=` answer a copy
// of the picture at one of the allowed widths, never larger than the picture,
// made once and kept on disk. Everything else about the answer is what it was
// for the original: immutable, nosniff, a sandbox policy, an ETag, no cookie.
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ImageProcessor } from '../../src/modules/media/application/ports.ts';
import * as f from './images.ts';
import { createMediaHttp, type MediaHttp } from './http-kit.ts';
import * as r from './real.ts';

const VIEW = z.object({ id: z.string(), url: z.string() });
const MEDIA = 'media.stores.test';

let h: MediaHttp;
const resizes: number[] = [];
let storeId: string;
let token: string;

beforeAll(async () => {
  h = await createMediaHttp({
    images: (inner): ImageProcessor => ({
      clean: (bytes, type) => inner.clean(bytes, type),
      resize: (bytes, type, width) => {
        resizes.push(width);
        return inner.resize(bytes, type, width);
      },
    }),
  });
  ({ storeId, token } = await h.member('resizer'));
});
afterAll(async () => {
  await h.close();
});

async function put(bytes: Uint8Array, filename: string): Promise<{ readonly path: string; readonly id: string }> {
  const reply = await h.call('POST', `/v1/stores/${storeId}/media`, { token, body: bytes, headers: { 'content-type': 'application/octet-stream', 'x-filename': filename } });
  const view = VIEW.parse(reply.json());
  return { path: new URL(view.url).pathname, id: view.id };
}

let wide: { readonly path: string; readonly id: string };
let original: Buffer;

beforeAll(async () => {
  wide = await put(await r.picture('jpeg', 1000, 500), 'wide.jpg');
  original = (await h.host(MEDIA, wide.path)).body;
});

const dims = async (bytes: Uint8Array): Promise<string> => {
  const meta = await r.inspect(bytes);
  return `${meta.width}x${meta.height} ${meta.format}`;
};

describe('a width asked for', () => {
  it('answers a copy at the next allowed width, with the proportions of the picture', async () => {
    const reply = await h.host(MEDIA, `${wide.path}?width=300`);
    expect(reply.status).toBe(200);
    expect(await dims(reply.body)).toBe('320x160 jpeg');
    expect(reply.body.byteLength).toBeLessThan(original.byteLength);
    expect(reply.headers['content-type']).toBe('image/jpeg');
    expect(reply.headers['content-length']).toBe(String(reply.body.byteLength));
  });

  it('keeps every header of the original answer, with an ETag of its own', async () => {
    const reply = await h.host(MEDIA, `${wide.path}?width=300`);
    expect(reply.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(String(reply.headers['content-security-policy'])).toMatch(/(^|;\s*)sandbox(\s*;|$)/u);
    expect(String(reply.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(reply.headers['cross-origin-resource-policy']).toBe('cross-origin');
    expect(reply.headers['access-control-allow-origin']).toBe('*');
    expect(reply.headers['set-cookie']).toBeUndefined();
    const etag = String(reply.headers['etag']);
    expect(etag).toMatch(/^"[0-9a-f]{64}-320"$/u);
    expect(etag).not.toBe(String((await h.host(MEDIA, wide.path)).headers['etag']));
  });

  it('answers 304 to its own ETag, and a HEAD with the length of the copy', async () => {
    const first = await h.host(MEDIA, `${wide.path}?width=300`);
    const cached = await h.host(MEDIA, `${wide.path}?width=300`, { headers: { 'if-none-match': String(first.headers['etag']) } });
    expect(cached.status).toBe(304);
    expect(cached.body.byteLength).toBe(0);
    const head = await h.host(MEDIA, `${wide.path}?width=300`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.body.byteLength).toBe(0);
    expect(head.headers['content-length']).toBe(String(first.body.byteLength));
  });

  it('gives the same copy for every width that snaps to one step', async () => {
    const [a, b, c] = await Promise.all([161, 250, 320].map((w) => h.host(MEDIA, `${wide.path}?width=${w}`)));
    expect(a?.body.equals(b?.body ?? Buffer.alloc(0))).toBe(true);
    expect(b?.body.equals(c?.body ?? Buffer.alloc(0))).toBe(true);
  });

  it('turns a height into a width: 100 high at 2:1 is 200 wide, so 320', async () => {
    expect(await dims((await h.host(MEDIA, `${wide.path}?height=100`)).body)).toBe('320x160 jpeg');
  });

  it('fits inside both when both are asked', async () => {
    expect(await dims((await h.host(MEDIA, `${wide.path}?width=900&height=100`)).body)).toBe('320x160 jpeg');
  });

  it('carries no metadata in the copy', async () => {
    const meta = await r.inspect((await h.host(MEDIA, `${wide.path}?width=640`)).body);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });
});

describe('what is not resized', () => {
  it('never upscales: a width at or beyond the picture gets the picture', async () => {
    for (const query of ['width=1000', 'width=1080', 'width=2048', 'width=4096', 'height=5000', 'width=5000&height=5000']) {
      const reply = await h.host(MEDIA, `${wide.path}?${query}`);
      expect(reply.status, query).toBe(200);
      expect(reply.body.equals(original), query).toBe(true);
    }
  });

  it('ignores a size that is not a whole number of pixels, and what it does not know', async () => {
    for (const query of ['width=abc', 'width=0', 'width=-5', 'width=1.5', 'width=', 'width=300px', 'width=300&width=640', 'size=300', 'w=300', 'width=99999999999', 'width[]=300']) {
      const reply = await h.host(MEDIA, `${wide.path}?${query}`);
      expect(reply.status, query).toBe(200);
      expect(reply.body.equals(original), query).toBe(true);
    }
  });

  it('leaves a font alone', async () => {
    const font = await put(f.woff2(), 'cairo.woff2');
    const reply = await h.host(MEDIA, `${font.path}?width=160`);
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('font/woff2');
    expect(Array.from(reply.body)).toEqual(Array.from(f.woff2()));
  });

  it('does not negotiate the format: a browser that takes WebP still gets the JPEG, and nothing says the answer varies', async () => {
    const reply = await h.host(MEDIA, `${wide.path}?width=640`, { headers: { accept: 'image/avif,image/webp,*/*' } });
    expect(reply.headers['content-type']).toBe('image/jpeg');
    expect(reply.headers['vary']).toBeUndefined();
    expect(await dims(reply.body)).toBe('640x320 jpeg');
  });

  it('keeps the 404 for a file that is not there, whatever the size', async () => {
    const reply = await h.host(MEDIA, `${wide.path.replace(/\.jpg$/u, '.png')}?width=300`);
    expect(reply.status).toBe(404);
  });
});

describe('formats', () => {
  it('a PNG stays a PNG with its transparency', async () => {
    const png = await put(await r.picture('png', 400, 300, { alpha: true }), 'a.png');
    const copy = (await h.host(MEDIA, `${png.path}?width=320`)).body;
    const meta = await r.inspect(copy);
    expect({ format: meta.format, width: meta.width, height: meta.height, alpha: meta.hasAlpha }).toEqual({ format: 'png', width: 320, height: 240, alpha: true });
  });

  it('a WebP stays a WebP, and an AVIF an AVIF', async () => {
    const webp = await put(await r.picture('webp', 400, 300), 'a.webp');
    expect(await dims((await h.host(MEDIA, `${webp.path}?width=320`)).body)).toBe('320x240 webp');
    const avif = await put(await r.picture('avif', 400, 300), 'a.avif');
    const reply = await h.host(MEDIA, `${avif.path}?width=320`);
    expect(reply.headers['content-type']).toBe('image/avif');
    expect(await dims(reply.body)).toBe('320x240 heif');
  });
});

describe('a copy is made once, and kept on disk', () => {
  it('computes at the first request, and is read from the disk after', async () => {
    const photo = await put(await r.picture('jpeg', 900, 600), 'once.jpg');
    const before = resizes.length;
    const first = await h.host(MEDIA, `${photo.path}?width=480`);
    const second = await h.host(MEDIA, `${photo.path}?width=400`);
    expect(resizes.slice(before)).toEqual([480]);
    expect(second.body.equals(first.body)).toBe(true);
  });

  it('puts the copy under the store, the hash of the original and its width', async () => {
    const photo = await put(await r.picture('jpeg', 800, 600), 'disk.jpg');
    await h.host(MEDIA, `${photo.path}?width=480`);
    const hash = sha256Of(photo.id, await listing());
    expect(await readdir(join(h.rig.derivedDir, storeId, hash))).toEqual(['480.jpg']);
  });

  it('makes the same copy once for twenty requests at the same moment', async () => {
    const photo = await put(await r.picture('jpeg', 1200, 800), 'burst.jpg');
    const before = resizes.length;
    const replies = await Promise.all(Array.from({ length: 20 }, () => h.host(MEDIA, `${photo.path}?width=800`)));
    expect(resizes.slice(before)).toEqual([800]);
    expect(replies.every((reply) => reply.status === 200 && reply.body.equals(replies[0]?.body ?? Buffer.alloc(0)))).toBe(true);
  });

  it('is removed with the picture', async () => {
    const photo = await put(await r.picture('jpeg', 700, 500), 'gone.jpg');
    await h.host(MEDIA, `${photo.path}?width=480`);
    const hash = sha256Of(photo.id, await listing());
    await h.call('DELETE', `/v1/stores/${storeId}/media/${photo.id}`, { token });
    await expect(readdir(join(h.rig.derivedDir, storeId, hash))).rejects.toThrow();
    expect((await h.host(MEDIA, `${photo.path}?width=480`)).status).toBe(404);
  });
});

async function listing(): Promise<readonly { readonly id: string; readonly sha256: string }[]> {
  const reply = await h.call('GET', `/v1/stores/${storeId}/media?limit=100`, { token });
  return z.object({ items: z.array(z.object({ id: z.string(), sha256: z.string() })) }).parse(reply.json()).items;
}
function sha256Of(id: string, items: readonly { readonly id: string; readonly sha256: string }[]): string {
  const found = items.find((item) => item.id === id);
  if (found === undefined) throw new Error('not listed');
  return found.sha256;
}
