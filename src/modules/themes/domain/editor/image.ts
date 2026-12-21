// An uploaded picture for a theme setting (spec 11.1, 13.4): png, jpg or webp, at most `LIMITS.imageFileBytes`.
// What it is comes from its first bytes (never its name or the type the browser said), and its name in the
// theme is made here from a slug of the file's name, the type it really is and a hash of its bytes, so the same
// picture is the same file and a name can never be a path.
import { createHash } from 'node:crypto';
import { LIMITS } from '../contract.ts';

export interface ThemeImageInput {
  readonly bytes: Uint8Array;
  readonly filename: string;
}

export type ThemeImageCode = 'theme_editor.image_empty' | 'theme_editor.image_too_large' | 'theme_editor.image_type' | 'theme_editor.image_dimensions';

export type ThemeImageResult =
  | {
      readonly ok: true;
      /** `hero-3fa9c1d2.png`: the file's name under assets/. */
      readonly name: string;
      /** `assets/hero-3fa9c1d2.png`: the path in the theme. */
      readonly path: string;
      readonly extension: '.png' | '.jpg' | '.webp';
      readonly width: number;
      readonly height: number;
    }
  | { readonly ok: false; readonly code: ThemeImageCode };

/** A side longer than this is not a picture for a web page; it also bounds what the renderer and the gate must decode. */
const MAX_SIDE = 12_000;

interface Sniffed {
  readonly extension: '.png' | '.jpg' | '.webp';
  readonly width: number;
  readonly height: number;
}

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function startsWith(bytes: Uint8Array, magic: readonly number[], at = 0): boolean {
  return bytes.length >= at + magic.length && magic.every((byte, i) => bytes[at + i] === byte);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.slice(at, at + length));
}

function sniffPng(bytes: Uint8Array): Sniffed | undefined {
  if (!startsWith(bytes, PNG_MAGIC) || bytes.length < 24 || ascii(bytes, 12, 4) !== 'IHDR') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { extension: '.png', width: view.getUint32(16), height: view.getUint32(20) };
}

function sniffJpeg(bytes: Uint8Array): Sniffed | undefined {
  if (!startsWith(bytes, [0xff, 0xd8, 0xff])) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1;
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { extension: '.jpg', height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    } else {
      at += 2 + view.getUint16(at + 2);
    }
  }
  return undefined;
}

function sniffWebp(bytes: Uint8Array): Sniffed | undefined {
  if (bytes.length < 30 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WEBP') return undefined;
  const kind = ascii(bytes, 12, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (kind === 'VP8X') return { extension: '.webp', width: 1 + (view.getUint16(24, true) | ((bytes[26] ?? 0) << 16)), height: 1 + (view.getUint16(27, true) | ((bytes[29] ?? 0) << 16)) };
  if (kind === 'VP8 ') return { extension: '.webp', width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  if (kind === 'VP8L') {
    const bits = view.getUint32(21, true);
    return { extension: '.webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return undefined;
}

function slugOf(filename: string): string {
  const base = filename.replace(/^.*[\\/]/u, '').replace(/\.[^.]*$/u, '');
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40).replace(/-+$/u, '');
  return slug === '' ? 'image' : slug;
}

export function checkThemeImage(input: ThemeImageInput): ThemeImageResult {
  const { bytes } = input;
  if (bytes.length === 0) return { ok: false, code: 'theme_editor.image_empty' };
  if (bytes.length > LIMITS.imageFileBytes) return { ok: false, code: 'theme_editor.image_too_large' };
  const sniffed = sniffPng(bytes) ?? sniffJpeg(bytes) ?? sniffWebp(bytes);
  if (sniffed === undefined || sniffed.width < 1 || sniffed.height < 1) return { ok: false, code: 'theme_editor.image_type' };
  if (sniffed.width > MAX_SIDE || sniffed.height > MAX_SIDE) return { ok: false, code: 'theme_editor.image_dimensions' };
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
  const name = `${slugOf(input.filename)}-${hash}${sniffed.extension}`;
  return { ok: true, name, path: `assets/${name}`, extension: sniffed.extension, width: sniffed.width, height: sniffed.height };
}
