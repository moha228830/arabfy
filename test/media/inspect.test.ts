// What the media module believes about an upload before it keeps it (SEC-4):
// the real type from the bytes, the size from the header, and a refusal for a
// name that lies, for SVG however it is dressed, and for anything too big.
import { describe, expect, it } from 'vitest';
import { validateUpload, type UploadClaim } from '../../src/modules/media/domain/upload.ts';
import { MAX_FONT_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from '../../src/modules/media/domain/limits.ts';
import * as f from './images.ts';

const claim = (filename: string, contentType?: string): UploadClaim => ({ filename, ...(contentType === undefined ? {} : { contentType }) });

function accepted(bytes: Uint8Array, name: string, contentType?: string) {
  const result = validateUpload(bytes, claim(name, contentType));
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.value;
}

function refusal(bytes: Uint8Array, name: string, contentType?: string): string {
  const result = validateUpload(bytes, claim(name, contentType));
  if (result.ok) throw new Error('expected a refusal');
  return result.code;
}

describe('the formats and where their sizes are read', () => {
  it.each([
    ['png', f.png(321, 123), 'image/png', 'a.png'],
    ['jpeg', f.jpeg(640, 480), 'image/jpeg', 'a.jpg'],
    ['progressive jpeg', f.jpeg(800, 600, { progressive: true }), 'image/jpeg', 'a.jpeg'],
    ['gif', f.gif(90, 60), 'image/gif', 'a.gif'],
    ['webp lossy', f.webpLossy(500, 400), 'image/webp', 'a.webp'],
    ['webp lossless', f.webpLossless(501, 401), 'image/webp', 'a.webp'],
    ['webp extended', f.webpExtended(1000, 700), 'image/webp', 'a.webp'],
    ['avif', f.avif(1200, 800), 'image/avif', 'a.avif'],
  ] as const)('%s', (_name, bytes, contentType, filename) => {
    const value = accepted(bytes, filename);
    expect(value).toMatchObject({ kind: 'image', contentType });
    expect(value.width).toBeGreaterThan(0);
    expect(value.height).toBeGreaterThan(0);
  });

  it.each([
    ['png', f.png(321, 123), 321, 123, 'a.png'],
    ['jpeg', f.jpeg(640, 480), 640, 480, 'a.jpg'],
    ['progressive jpeg', f.jpeg(800, 600, { progressive: true }), 800, 600, 'a.jpg'],
    ['gif', f.gif(90, 60), 90, 60, 'a.gif'],
    ['webp lossy', f.webpLossy(500, 400), 500, 400, 'a.webp'],
    ['webp lossless', f.webpLossless(501, 401), 501, 401, 'a.webp'],
    ['webp extended', f.webpExtended(1000, 700), 1000, 700, 'a.webp'],
    ['avif', f.avif(1200, 800), 1200, 800, 'a.avif'],
    ['avif, the largest of several sizes', f.avif(100, 100, [[3000, 2000], [50, 50]]), 3000, 2000, 'a.avif'],
  ] as const)('reads the size of a %s from its header', (_name, bytes, width, height, filename) => {
    expect(accepted(bytes, filename)).toMatchObject({ width, height });
  });

  it('takes a WOFF2 font, with no size', () => {
    expect(accepted(f.woff2(), 'cairo.woff2')).toEqual({ kind: 'font', contentType: 'font/woff2' });
  });

  it('knows the extension in any case and the content type as the client wrote it', () => {
    expect(accepted(f.png(10, 10), 'PHOTO.PNG', 'image/png; charset=binary').contentType).toBe('image/png');
    expect(accepted(f.jpeg(10, 10), 'a.JPEG', 'application/octet-stream').contentType).toBe('image/jpeg');
    expect(accepted(f.png(10, 10), 'صورة المنتج.png').contentType).toBe('image/png');
  });
});

describe('SEC-4: a name that lies, and bytes that are nothing we keep', () => {
  it.each([
    ['png bytes named .jpg', f.png(10, 10), 'a.jpg'],
    ['jpeg bytes named .png', f.jpeg(10, 10), 'a.png'],
    ['gif bytes named .webp', f.gif(10, 10), 'a.webp'],
    ['png bytes named .woff2', f.png(10, 10), 'a.woff2'],
    ['font bytes named .png', f.woff2(), 'a.png'],
    ['png bytes named .html', f.png(10, 10), 'a.html'],
    ['png bytes named .php', f.png(10, 10), 'shell.php'],
    ['png bytes named .png.html', f.png(10, 10), 'a.png.html'],
    ['png bytes with no extension', f.png(10, 10), 'photo'],
    ['png bytes with an empty extension', f.png(10, 10), 'photo.'],
  ])('refuses %s', (_name, bytes, filename) => {
    expect(refusal(bytes, filename)).toBe('media.type_mismatch');
  });

  it('refuses a content type that disagrees with the bytes', () => {
    expect(refusal(f.jpeg(10, 10), 'a.jpg', 'image/png')).toBe('media.type_mismatch');
    expect(refusal(f.png(10, 10), 'a.png', 'text/html')).toBe('media.type_mismatch');
  });

  it.each([
    ['html named .png', f.html(), 'a.png'],
    ['an executable named .png', f.exe(), 'a.png'],
    ['text named .jpg', new TextEncoder().encode('just words'), 'a.jpg'],
    ['a woff (not woff2) font', new Uint8Array([0x77, 0x4f, 0x46, 0x46, 0, 1, 0, 0, 0, 0, 0, 64, ...f.zeros(52)]), 'a.woff2'],
    ['a ttf font', new Uint8Array([0, 1, 0, 0, 0, 10, 0x80, 0, 0, 3, 0, 0, ...f.zeros(52)]), 'a.ttf'],
    ['a pdf', new TextEncoder().encode('%PDF-1.7 ....'), 'a.pdf'],
    ['a zip named .png', new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0, ...f.zeros(40)]), 'a.png'],
  ])('refuses %s: not a type we keep', (_name, bytes, filename) => {
    expect(refusal(bytes, filename)).toBe('media.unsupported_type');
  });

  it('refuses nothing at all', () => {
    expect(refusal(new Uint8Array(), 'a.png')).toBe('media.empty');
  });
});

describe('SEC-4: SVG is refused however it is named or dressed', () => {
  it.each([
    ['named .svg', f.svg(), 'logo.svg'],
    ['named .svg in capitals', f.svg(), 'LOGO.SVG'],
    ['named .svgz', f.svg(), 'logo.svgz'],
    ['named .png', f.svg(), 'logo.png'],
    ['named .jpg', f.svg(), 'logo.jpg'],
    ['with no extension', f.svg(), 'logo'],
    ['with a byte order mark, an xml prolog, a doctype and a comment', f.svgWithProlog(), 'logo.png'],
    ['in capitals', f.svgUpperCase(), 'logo.png'],
    ['in UTF-16', f.svgUtf16(), 'logo.png'],
    ['named .svg with the bytes of a png', f.png(10, 10), 'logo.svg'],
  ])('refuses an svg %s', (_name, bytes, filename) => {
    expect(refusal(bytes, filename)).toBe('media.svg_refused');
  });

  it.each(['image/svg+xml', 'IMAGE/SVG+XML; charset=utf-8', 'text/xml+svg'])('refuses the content type %s, whatever the bytes', (type) => {
    expect(refusal(f.png(10, 10), 'a.png', type)).toBe('media.svg_refused');
  });

  it('finds an svg that opens late in the file', () => {
    const late = new TextEncoder().encode(`${' '.repeat(1500)}<svg onload="alert(1)"></svg>`);
    expect(refusal(late, 'a.png')).toBe('media.svg_refused');
  });
});

describe('limits', () => {
  it('takes an image of exactly the size cap and refuses one byte more', () => {
    expect(accepted(f.png(10, 10, MAX_IMAGE_BYTES), 'a.png').kind).toBe('image');
    expect(refusal(f.png(10, 10, MAX_IMAGE_BYTES + 1), 'a.png')).toBe('media.too_large');
    expect(refusal(f.jpeg(10, 10, { padTo: MAX_IMAGE_BYTES + 1 }), 'a.jpg')).toBe('media.too_large');
  });

  it('takes a font up to its cap', () => {
    expect(accepted(f.woff2(MAX_FONT_BYTES), 'a.woff2').kind).toBe('font');
    expect(refusal(f.woff2(MAX_FONT_BYTES + 1), 'a.woff2')).toBe('media.too_large');
  });

  it('takes a side of the cap and refuses one pixel more, in every format', () => {
    for (const [make, name] of [
      [(w: number, h: number) => f.png(w, h), 'a.png'],
      [(w: number, h: number) => f.jpeg(w, h), 'a.jpg'],
      [(w: number, h: number) => f.gif(w, h), 'a.gif'],
      [(w: number, h: number) => f.webpLossy(w, h), 'a.webp'],
      [(w: number, h: number) => f.webpLossless(w, h), 'a.webp'],
      [(w: number, h: number) => f.webpExtended(w, h), 'a.webp'],
      [(w: number, h: number) => f.avif(w, h), 'a.avif'],
    ] as const) {
      expect(accepted(make(MAX_IMAGE_SIDE, 100), name).width).toBe(MAX_IMAGE_SIDE);
      expect(refusal(make(MAX_IMAGE_SIDE + 1, 100), name)).toBe('media.too_many_pixels');
      expect(refusal(make(100, MAX_IMAGE_SIDE + 1), name)).toBe('media.too_many_pixels');
    }
  });

  it('refuses a picture whose area is too big although each side is allowed', () => {
    const wide = Math.floor(MAX_IMAGE_PIXELS / MAX_IMAGE_SIDE);
    expect(accepted(f.png(MAX_IMAGE_SIDE, wide), 'a.png').height).toBe(wide);
    expect(refusal(f.png(MAX_IMAGE_SIDE, wide + 1), 'a.png')).toBe('media.too_many_pixels');
  });

  it.each([
    ['a png cut after its signature', f.png(10, 10).slice(0, 12), 'a.png'],
    ['a png with a zero width', f.png(0, 10), 'a.png'],
    ['a jpeg with no frame header', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xda, 0, 2]), 'a.jpg'],
    ['a jpeg with a zero height', f.jpeg(10, 0), 'a.jpg'],
    ['a jpeg whose segment runs past the end', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0]), 'a.jpg'],
    ['a gif cut short', f.gif(10, 10).slice(0, 8), 'a.gif'],
    ['a webp cut short', f.webpLossy(10, 10).slice(0, 20), 'a.webp'],
    ['a webp of a chunk we do not know', new Uint8Array([...Array.from('RIFF', (c) => c.charCodeAt(0)), 4, 0, 0, 0, ...Array.from('WEBPABCD', (c) => c.charCodeAt(0)), 0, 0, 0, 0]), 'a.webp'],
    ['an avif with no size box', f.avif(10, 10).slice(0, 28), 'a.avif'],
    ['a woff2 whose length field is wrong', f.woff2(64, { lengthField: 9999 }), 'a.woff2'],
  ])('refuses %s: its size cannot be read', (_name, bytes, filename) => {
    expect(refusal(bytes, filename)).toBe('media.unreadable');
  });
});
