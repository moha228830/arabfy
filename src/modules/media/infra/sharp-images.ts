// ImageProcessor on sharp (libvips). Two jobs, one policy.
//
// Re-encoding an upload: the picture is decoded and written again, so what is
// stored is pixels in a fresh file. sharp drops every piece of metadata unless
// it is asked to keep it (EXIF with the GPS position, XMP, IPTC, comments, PNG
// text), `rotate()` turns the pixels upright by the EXIF orientation first, and
// the colours go to sRGB with an sRGB profile written in, so a wide-gamut
// screen shows what was meant. The format family stays: JPEG, PNG (lossless),
// WebP (lossless if it was), AVIF and a still GIF. An animation is refused:
// keeping its first frame would change the picture without a word.
//
// A decompression bomb is refused before any pixel is decoded: the header is
// read first and its sides and area are judged against the limits, and sharp
// is told the same area as `limitInputPixels` for a header that lies. A damaged
// or truncated file is an error (`failOn: 'error'`), not a half picture.
//
// CPU: libvips runs `concurrency` threads per job and keeps no file cache and a
// small operation cache; how many copies are made at once is the business of
// the application's limiter.
import sharp from 'sharp';
import type { Sharp } from 'sharp';
import type { CleanRefusal, CleanResult, ImageProcessor } from '../application/ports.ts';
import { MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from '../domain/limits.ts';
import type { MediaType } from '../domain/media.ts';

const INPUT = { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error', sequentialRead: true } as const;

/** The libvips name of each type. AVIF is HEIF with an AV1 payload. */
const FORMAT: Readonly<Partial<Record<MediaType, string>>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'heif',
};

export interface SharpImagesOptions {
  /** Threads libvips may use for one job. */
  readonly concurrency?: number;
}

/** A WebP made lossless says so in its first picture chunk (VP8L); the chunks are walked, never searched. */
function isLosslessWebp(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 12;
  while (at + 8 <= bytes.length) {
    const kind = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (kind === 'VP8L') return true;
    if (kind === 'VP8 ') return false;
    at += 8 + view.getUint32(at + 4, true) + (view.getUint32(at + 4, true) % 2);
  }
  return false;
}

/** The encoder of a type. A copy is written a little tighter than the stored picture: it is for a screen, not for keeping. */
function encode(pipeline: Sharp, type: MediaType, options: { readonly lossless: boolean; readonly copy: boolean }): Sharp {
  const coloured = pipeline.withIccProfile('srgb');
  if (type === 'image/jpeg') return coloured.jpeg({ quality: options.copy ? 80 : 88, progressive: true });
  if (type === 'image/png') return coloured.png({ compressionLevel: 9 });
  if (type === 'image/webp') return coloured.webp(options.lossless ? { lossless: true } : { quality: options.copy ? 80 : 88 });
  if (type === 'image/avif') return coloured.avif({ quality: options.copy ? 55 : 62, effort: 4 });
  if (type === 'image/gif') return coloured.gif();
  throw new Error('a font is not a picture');
}

const refuse = (code: CleanRefusal): CleanResult => ({ ok: false, code });

export function createSharpImages(options: SharpImagesOptions = {}): ImageProcessor {
  sharp.concurrency(options.concurrency ?? 2);
  sharp.cache({ files: 0, memory: 64, items: 32 });

  return {
    async clean(bytes, type) {
      const expected = FORMAT[type];
      try {
        const meta = await sharp(bytes, INPUT).metadata();
        if (expected === undefined || meta.format !== expected || (type === 'image/avif' && meta.compression !== 'av1')) return refuse('media.unreadable');
        if (meta.width === undefined || meta.height === undefined) return refuse('media.unreadable');
        if (meta.width > MAX_IMAGE_SIDE || meta.height > MAX_IMAGE_SIDE || meta.width * meta.height > MAX_IMAGE_PIXELS) return refuse('media.too_many_pixels');
        if ((meta.pages ?? 1) > 1) return refuse('media.animated_refused');
        const { data, info } = await encode(sharp(bytes, INPUT).rotate(), type, { lossless: type === 'image/webp' && isLosslessWebp(bytes), copy: false }).toBuffer({ resolveWithObject: true });
        return { ok: true, image: { bytes: new Uint8Array(data), contentType: type, width: info.width, height: info.height } };
      } catch (error) {
        return refuse(error instanceof Error && /pixel limit/iu.test(error.message) ? 'media.too_many_pixels' : 'media.unreadable');
      }
    },

    async resize(bytes, type, width) {
      const pipeline = sharp(bytes, INPUT).resize({ width, withoutEnlargement: true, fit: 'inside' });
      return new Uint8Array(await encode(pipeline, type, { lossless: type === 'image/webp' && isLosslessWebp(bytes), copy: true }).toBuffer());
    },
  };
}
