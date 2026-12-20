// The encoder itself (infra), without a database: what it refuses before it
// decodes, and what a copy of a picture holds.
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createSharpImages } from '../../src/modules/media/infra/sharp-images.ts';
import * as r from './real.ts';

const images = createSharpImages({ concurrency: 1 });

describe('sharp is loaded and bounded', () => {
  it('uses the one thread asked for, and does not keep a cache of files', () => {
    expect(sharp.concurrency()).toBe(1);
    expect(sharp.cache().files.max).toBe(0);
  });
});

describe('a decompression bomb is refused cheaply', () => {
  it('refuses a picture with more pixels than the limit, from its header, without decoding it', async () => {
    // 8000 x 8000 grey pixels: 64 million, and a PNG of well under a megabyte.
    const bomb = await sharp(Buffer.alloc(8000 * 8000), { raw: { width: 8000, height: 8000, channels: 1 } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.byteLength).toBeLessThan(2 * 1024 * 1024);
    const started = Date.now();
    expect(await images.clean(new Uint8Array(bomb), 'image/png')).toEqual({ ok: false, code: 'media.too_many_pixels' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('refuses a picture that is too wide even when its area is small', async () => {
    const strip = await sharp({ create: { width: 5000, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    expect(await images.clean(new Uint8Array(strip), 'image/png')).toEqual({ ok: false, code: 'media.too_many_pixels' });
  });

  it('refuses bytes that are not a picture of the type they claim', async () => {
    const png = await r.picture('png');
    expect(await images.clean(png, 'image/jpeg')).toEqual({ ok: false, code: 'media.unreadable' });
    expect(await images.clean(new Uint8Array([1, 2, 3, 4]), 'image/png')).toEqual({ ok: false, code: 'media.unreadable' });
  });

  it('refuses a truncated picture instead of keeping what was readable', async () => {
    const jpeg = await r.picture('jpeg', 300, 300);
    expect(await images.clean(jpeg.slice(0, jpeg.byteLength - 400), 'image/jpeg')).toEqual({ ok: false, code: 'media.unreadable' });
  });
});

describe('resize', () => {
  it('makes a copy of the width asked, in the format of the picture, without metadata', async () => {
    const photo = await r.photo({ width: 640, height: 320 });
    const cleaned = await images.clean(photo, 'image/jpeg');
    if (!cleaned.ok) throw new Error('refused');
    const copy = await images.resize(cleaned.image.bytes, 'image/jpeg', 320);
    const meta = await r.inspect(copy);
    expect({ format: meta.format, width: meta.width, height: meta.height, exif: meta.exif }).toEqual({ format: 'jpeg', width: 320, height: 160, exif: undefined });
  });

  it('does not enlarge', async () => {
    const small = await r.picture('png', 100, 50);
    const copy = await images.resize(small, 'image/png', 320);
    expect((await r.inspect(copy)).width).toBe(100);
  });
});
