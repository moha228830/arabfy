// An upload is re-encoded (spec 17: "إعادة ترميز الصور"): what is stored is the
// picture's pixels in a fresh file, oriented the right way up, with nothing a
// camera wrote in it. A phone photo carries the merchant's GPS position; none
// of it may reach the public media host.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createMediaRig, type MediaRig } from './kit.ts';
import * as f from './images.ts';
import * as r from './real.ts';

let rig: MediaRig;
beforeAll(async () => {
  rig = await createMediaRig();
});
afterAll(async () => {
  await rig.close();
});

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
let counter = 0;
const fresh = (): string => `proc-${(counter += 1)}`;

async function store(bytes: Uint8Array, filename: string): Promise<{ readonly stored: Uint8Array; readonly media: Awaited<ReturnType<typeof rig.service.upload>>['media'] }> {
  const { id, actor } = await rig.store(fresh());
  const { media } = await rig.service.upload(actor, id, { bytes, filename });
  const stored = await rig.blobs.get(media.storageKey);
  if (stored === undefined) throw new Error('the upload left no file');
  return { stored, media };
}

async function refusal(bytes: Uint8Array, filename: string): Promise<string> {
  const { id, actor } = await rig.store(fresh());
  try {
    await rig.service.upload(actor, id, { bytes, filename });
  } catch (error) {
    if (error instanceof AppError) return `${error.kind}:${error.code}`;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the fixtures are what the tests say they are', () => {
  it('a photo carries EXIF with GPS, a maker, an orientation, an XMP packet and a comment', async () => {
    const bytes = await r.photo({ orientation: 6 });
    const meta = await r.inspect(bytes);
    expect(meta.orientation).toBe(6);
    expect(meta.exif).toBeDefined();
    // The GPS IFD pointer (tag 0x8825, little endian) sits in the EXIF block.
    expect(Buffer.from(meta.exif ?? []).includes(Buffer.from([0x25, 0x88]))).toBe(true);
    for (const secret of Object.values(r.SECRETS)) expect(r.contains(bytes, secret), secret).toBe(true);
  });
});

describe('a photo comes out clean', () => {
  it('has no EXIF, no GPS, no XMP and no comment, in the metadata and in the raw bytes', async () => {
    const { stored } = await store(await r.photo({ orientation: 6 }), 'holiday.jpg');
    const meta = await r.inspect(stored);
    expect(meta.exif).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(meta.iptc).toBeUndefined();
    expect(meta.tifftagPhotoshop).toBeUndefined();
    expect(meta.comments).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    for (const secret of Object.values(r.SECRETS)) expect(r.contains(stored, secret), secret).toBe(false);
    for (const marker of ['Exif', 'xpacket', 'ns.adobe.com']) expect(r.contains(stored, marker), marker).toBe(false);
  });

  it('is turned upright by its orientation tag, and its size is the upright size', async () => {
    // Stored 64 wide and 32 high, red left of blue, and the camera says: turn it a quarter clockwise.
    const { stored, media } = await store(await r.photo({ width: 64, height: 32, orientation: 6 }), 'turned.jpg');
    expect({ width: media.width, height: media.height }).toEqual({ width: 32, height: 64 });
    const upright = await r.pixels(stored);
    expect({ width: upright.width, height: upright.height }).toEqual({ width: 32, height: 64 });
    const at = (x: number, y: number): number[] => Array.from(upright.data.subarray((y * upright.width + x) * upright.channels, (y * upright.width + x) * upright.channels + 3));
    // Red was on the left, so a quarter turn clockwise puts it on top.
    expect(at(16, 4)[0]).toBeGreaterThan(200);
    expect(at(16, 4)[2]).toBeLessThan(60);
    expect(at(16, 60)[2]).toBeGreaterThan(200);
    expect(at(16, 60)[0]).toBeLessThan(60);
  });

  it('keeps an sRGB profile, so a wide-gamut screen shows the colours as they were meant', async () => {
    const { stored } = await store(await r.photo(), 'p.jpg');
    const meta = await r.inspect(stored);
    expect(meta.space).toBe('srgb');
    expect(meta.icc).toBeDefined();
    // An ICC profile spells its description in UTF-16: the profile is the standard sRGB one.
    const icc = Buffer.from(meta.icc ?? []);
    expect(icc.subarray(16, 20).toString('latin1')).toBe('RGB ');
    expect(icc.includes(Buffer.from([0, 0x73, 0, 0x52, 0, 0x47, 0, 0x42]))).toBe(true);
  });

  it('is judged by what was stored: the size, the hash and the dimensions are the processed picture\'s', async () => {
    const original = await r.photo({ width: 80, height: 40, orientation: 8 });
    const { stored, media } = await store(original, 'a.jpg');
    expect(stored).not.toEqual(original);
    expect(media.byteSize).toBe(stored.byteLength);
    expect(media.sha256).toBe(sha(stored));
    expect(media.storageKey.endsWith(`/${sha(stored)}`)).toBe(true);
    expect({ width: media.width, height: media.height }).toEqual({ width: 40, height: 80 });
    expect(media.contentType).toBe('image/jpeg');
  });

  it('is the same file whatever metadata it was sent with: the same pixels are one row', async () => {
    const { id, actor } = await rig.store(fresh());
    const plain = await r.picture('jpeg', 48, 32, { bare: true });
    const tagged = await r.picture('jpeg');
    const first = await rig.service.upload(actor, id, { bytes: plain, filename: 'a.jpg' });
    const second = await rig.service.upload(actor, id, { bytes: tagged, filename: 'b.jpg' });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.media.id).toBe(first.media.id);
  });
});

describe('the format stays what it was', () => {
  it('a PNG stays a PNG, pixel for pixel, with its transparency and without its text or EXIF', async () => {
    const original = await r.picture('png', 40, 30, { alpha: true });
    const { stored, media } = await store(original, 'a.png');
    expect(media.contentType).toBe('image/png');
    expect((await r.inspect(stored)).format).toBe('png');
    expect((await r.inspect(stored)).exif).toBeUndefined();
    expect(r.contains(stored, r.SECRETS.make)).toBe(false);
    const before = await r.pixels(original);
    const after = await r.pixels(stored);
    expect(after.channels).toBe(4);
    expect(after.data.equals(before.data)).toBe(true);
  });

  it('a lossless WebP stays lossless: its pixels do not change', async () => {
    const original = await r.picture('webp', 40, 30, { lossless: true });
    const { stored, media } = await store(original, 'a.webp');
    expect(media.contentType).toBe('image/webp');
    expect((await r.inspect(stored)).format).toBe('webp');
    expect((await r.pixels(stored)).data.equals((await r.pixels(original)).data)).toBe(true);
    expect(r.contains(stored, r.SECRETS.make)).toBe(false);
  });

  it('a lossy WebP stays a WebP, and an AVIF stays an AVIF, both clean', async () => {
    const webp = await store(await r.picture('webp'), 'a.webp');
    expect(webp.media.contentType).toBe('image/webp');
    expect((await r.inspect(webp.stored)).exif).toBeUndefined();
    const avif = await store(await r.picture('avif'), 'a.avif');
    expect(avif.media.contentType).toBe('image/avif');
    const meta = await r.inspect(avif.stored);
    expect(meta.format).toBe('heif');
    expect(meta.compression).toBe('av1');
    expect(meta.exif).toBeUndefined();
    expect(r.contains(avif.stored, r.SECRETS.make)).toBe(false);
  });

  it('a still GIF stays a GIF', async () => {
    const { stored, media } = await store(await r.picture('gif', 16, 16), 'a.gif');
    expect(media.contentType).toBe('image/gif');
    expect((await r.inspect(stored)).format).toBe('gif');
    expect({ width: media.width, height: media.height }).toEqual({ width: 16, height: 16 });
  });

  it('an animated GIF is refused, not flattened to its first frame without a word', async () => {
    expect(await refusal(await r.animatedGif(), 'a.gif')).toBe('invalid:media.animated_refused');
  });

  it('a font is stored exactly as it was sent', async () => {
    const { stored } = await store(f.woff2(), 'cairo.woff2');
    expect(stored).toEqual(f.woff2());
  });
});

describe('what cannot be decoded is refused, and nothing is kept', () => {
  it('a picture with a true header and a broken body', async () => {
    const good = await r.picture('jpeg', 200, 200);
    const broken = good.slice(0, Math.floor(good.byteLength / 2));
    expect(await refusal(broken, 'a.jpg')).toBe('invalid:media.unreadable');
  });

  it('a header that is only a header (no pixels behind it)', async () => {
    expect(await refusal(f.jpeg(100, 100), 'a.jpg')).toBe('invalid:media.unreadable');
  });

  it('every refusal of before still stands', async () => {
    expect(await refusal(f.svg(), 'a.svg')).toBe('invalid:media.svg_refused');
    expect(await refusal(await r.picture('png'), 'a.jpg')).toBe('invalid:media.type_mismatch');
    expect(await refusal(f.png(4097, 10), 'a.png')).toBe('invalid:media.too_many_pixels');
  });
});

