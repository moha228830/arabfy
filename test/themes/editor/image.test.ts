// An uploaded picture for a theme setting (spec 11.1, 13.4): png, jpg or webp, at most 2 MiB, and what it is
// is decided by its first bytes, never by its name or the type the browser says.
import { describe, expect, it } from 'vitest';
import { checkThemeImage } from '../../../src/modules/themes/domain/editor/image.ts';

function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}
function jpeg(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8]);
  new DataView(bytes.buffer).setUint16(13, height);
  new DataView(bytes.buffer).setUint16(15, width);
  return bytes;
}
function webp(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58]);
  bytes[24] = (width - 1) & 0xff;
  bytes[25] = ((width - 1) >> 8) & 0xff;
  bytes[27] = (height - 1) & 0xff;
  bytes[28] = ((height - 1) >> 8) & 0xff;
  return bytes;
}

describe('checkThemeImage', () => {
  it('accepts png, jpeg and webp, and reads their size', () => {
    expect(checkThemeImage({ bytes: png(640, 480), filename: 'Hero Photo.PNG' })).toMatchObject({ ok: true, width: 640, height: 480, extension: '.png' });
    expect(checkThemeImage({ bytes: jpeg(800, 600), filename: 'a.jpg' })).toMatchObject({ ok: true, width: 800, height: 600, extension: '.jpg' });
    expect(checkThemeImage({ bytes: webp(300, 200), filename: 'a.webp' })).toMatchObject({ ok: true, width: 300, height: 200, extension: '.webp' });
  });

  it('names the file from what it is, not what it is called, and keeps the name a safe plain path', () => {
    const result = checkThemeImage({ bytes: png(1, 1), filename: '../../Evil Name؟.jpg' });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.name).toMatch(/^[a-z0-9-]{1,40}-[0-9a-f]{8}\.png$/u);
      expect(result.path).toBe(`assets/${result.name}`);
    }
  });

  it('refuses a file over 2 MiB, an empty one and one that is not a picture', () => {
    const big = png(1, 1);
    const huge = new Uint8Array(2 * 1024 * 1024 + 1);
    huge.set(big);
    expect(checkThemeImage({ bytes: huge, filename: 'a.png' })).toEqual({ ok: false, code: 'theme_editor.image_too_large' });
    expect(checkThemeImage({ bytes: new Uint8Array(), filename: 'a.png' })).toEqual({ ok: false, code: 'theme_editor.image_empty' });
    expect(checkThemeImage({ bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), filename: 'a.png' })).toEqual({ ok: false, code: 'theme_editor.image_type' });
    expect(checkThemeImage({ bytes: new TextEncoder().encode('GIF89a......'), filename: 'a.gif' })).toEqual({ ok: false, code: 'theme_editor.image_type' });
  });

  it('refuses a picture whose size cannot be read or is absurd', () => {
    expect(checkThemeImage({ bytes: png(0, 0), filename: 'a.png' })).toEqual({ ok: false, code: 'theme_editor.image_type' });
    expect(checkThemeImage({ bytes: png(20000, 20000), filename: 'a.png' })).toEqual({ ok: false, code: 'theme_editor.image_dimensions' });
  });

  it('gives the same name to the same bytes and another to other bytes', () => {
    const a = checkThemeImage({ bytes: png(2, 2), filename: 'x.png' });
    const b = checkThemeImage({ bytes: png(2, 2), filename: 'x.png' });
    const c = checkThemeImage({ bytes: png(3, 3), filename: 'x.png' });
    expect(a.ok && b.ok && c.ok && a.name === b.name && a.name !== c.name).toBe(true);
  });
});
