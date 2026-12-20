// What an upload is, judged by its bytes and never by its name (SEC-4, spec 17).
//
//   1. the claim (file name and content type) may say SVG: refused, whatever the bytes;
//   2. the bytes are sniffed: SVG text however it is dressed is refused; a magic
//      number says JPEG, PNG, GIF, WebP, AVIF or WOFF2; anything else is refused;
//   3. the name's extension and the declared content type must agree with the bytes;
//   4. the size cap of the kind, then the picture's own size read from its header
//      against the side and area caps.
//
// This judges the bytes as sent and reads the header only. A picture that passes
// is then decoded and re-encoded by the media service (EXIF, GPS and every other
// piece of metadata dropped, the size and hash taken from the new file); a font
// is kept exactly as sent.
import { avifSize, isAvif } from './avif.ts';
import { MAX_FONT_BYTES, MAX_IMAGE_BYTES, MAX_IMAGE_PIXELS, MAX_IMAGE_SIDE } from './limits.ts';
import { EXTENSIONS, type MediaKind, type MediaType } from './media.ts';
import { gifSize, jpegSize, pngSize, webpSize, woff2Valid, type Size } from './readers.ts';

export interface UploadClaim {
  /** The name the client gave the file. Only its extension is read; it is never stored or used as a path. */
  readonly filename: string;
  /** The Content-Type the client sent, if any. */
  readonly contentType?: string;
}

export interface Inspected {
  readonly kind: MediaKind;
  readonly contentType: MediaType;
  readonly width?: number;
  readonly height?: number;
}

export type UploadRefusal =
  | 'media.empty'
  | 'media.svg_refused'
  | 'media.unsupported_type'
  | 'media.type_mismatch'
  | 'media.too_large'
  | 'media.unreadable'
  | 'media.too_many_pixels';

export type UploadResult = { readonly ok: true; readonly value: Inspected } | { readonly ok: false; readonly code: UploadRefusal };

const refuse = (code: UploadRefusal): UploadResult => ({ ok: false, code });
const startsWith = (bytes: Uint8Array, ...magic: number[]): boolean => magic.every((byte, i) => bytes[i] === byte);
const ascii = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));

const SNIFF_WINDOW = 4096;
const SVG_MARKUP = /<\s*svg[\s>/]|<!doctype\s+svg/iu;

/** Text, in any of the encodings a browser would read, that opens an SVG anywhere in its first 4 KiB. */
function looksLikeSvg(bytes: Uint8Array): boolean {
  const window = bytes.subarray(0, SNIFF_WINDOW);
  const latin = new TextDecoder('latin1').decode(window);
  if (SVG_MARKUP.test(latin)) return true;
  if (startsWith(window, 0xff, 0xfe)) return SVG_MARKUP.test(new TextDecoder('utf-16le').decode(window));
  if (startsWith(window, 0xfe, 0xff)) return SVG_MARKUP.test(new TextDecoder('utf-16be').decode(window));
  return false;
}

function claimsSvg(claim: UploadClaim): boolean {
  const extension = extensionOf(claim.filename);
  const type = mediaTypeOf(claim.contentType);
  return extension === 'svg' || extension === 'svgz' || (type?.includes('svg') ?? false);
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot + 1).trim().toLowerCase();
}

function mediaTypeOf(contentType: string | undefined): string | undefined {
  const type = contentType?.split(';', 1)[0]?.trim().toLowerCase();
  return type === undefined || type === '' ? undefined : type;
}

interface Sniffed {
  readonly contentType: MediaType;
  readonly size: Size | undefined;
}

/** The type the bytes say they are, with the picture's size when the format has one. */
function sniff(bytes: Uint8Array): Sniffed | undefined {
  if (startsWith(bytes, 0xff, 0xd8, 0xff)) return { contentType: 'image/jpeg', size: jpegSize(bytes) };
  if (startsWith(bytes, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { contentType: 'image/png', size: pngSize(bytes) };
  if (ascii(bytes, 0, 4) === 'GIF8' && (ascii(bytes, 4, 2) === '7a' || ascii(bytes, 4, 2) === '9a')) return { contentType: 'image/gif', size: gifSize(bytes) };
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return { contentType: 'image/webp', size: webpSize(bytes) };
  if (isAvif(bytes)) return { contentType: 'image/avif', size: avifSize(bytes) };
  if (ascii(bytes, 0, 4) === 'wOF2') return { contentType: 'font/woff2', size: woff2Valid(bytes) ? { width: 0, height: 0 } : undefined };
  return undefined;
}

export function validateUpload(bytes: Uint8Array, claim: UploadClaim): UploadResult {
  if (bytes.byteLength === 0) return refuse('media.empty');
  if (claimsSvg(claim) || looksLikeSvg(bytes)) return refuse('media.svg_refused');

  const sniffed = sniff(bytes);
  if (sniffed === undefined) return refuse('media.unsupported_type');
  const { contentType } = sniffed;

  if (!EXTENSIONS[contentType].includes(extensionOf(claim.filename))) return refuse('media.type_mismatch');
  const declared = mediaTypeOf(claim.contentType);
  if (declared !== undefined && declared !== 'application/octet-stream' && declared !== contentType) return refuse('media.type_mismatch');

  const kind: MediaKind = contentType === 'font/woff2' ? 'font' : 'image';
  if (bytes.byteLength > (kind === 'font' ? MAX_FONT_BYTES : MAX_IMAGE_BYTES)) return refuse('media.too_large');
  if (sniffed.size === undefined) return refuse('media.unreadable');
  if (kind === 'font') return { ok: true, value: { kind, contentType } };

  const { width, height } = sniffed.size;
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) return refuse('media.too_many_pixels');
  return { ok: true, value: { kind, contentType, width, height } };
}
