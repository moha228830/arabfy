// The size of an image, read from its own header, before any decoder is asked
// to open it (a decompression bomb is refused here for the price of a few
// bytes). Each reader takes the whole file and answers
// undefined when the header is cut short or does not hold what its format
// must: a file whose size cannot be read is not kept.
export interface Size {
  readonly width: number;
  readonly height: number;
}

const view = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const text = (bytes: Uint8Array, at: number, length: number): string => String.fromCharCode(...bytes.subarray(at, at + length));
const positive = (width: number, height: number): Size | undefined => (width > 0 && height > 0 ? { width, height } : undefined);

export function pngSize(bytes: Uint8Array): Size | undefined {
  if (bytes.length < 24 || text(bytes, 12, 4) !== 'IHDR') return undefined;
  const v = view(bytes);
  return positive(v.getUint32(16), v.getUint32(20));
}

export function gifSize(bytes: Uint8Array): Size | undefined {
  if (bytes.length < 10) return undefined;
  const v = view(bytes);
  return positive(v.getUint16(6, true), v.getUint16(8, true));
}

/** Frame headers: SOF0 to SOF15, except the tables (DHT C4, JPG C8, DAC CC). */
const isFrame = (marker: number): boolean => marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

export function jpegSize(bytes: Uint8Array): Size | undefined {
  const v = view(bytes);
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xff) {
      at += 1; // fill byte
    } else if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2; // no length
    } else if (marker === 0xda || marker === 0xd9) {
      return undefined; // the scan or the end came before any frame header
    } else {
      const length = v.getUint16(at + 2);
      if (length < 2) return undefined;
      if (isFrame(marker)) return at + 9 <= bytes.length ? positive(v.getUint16(at + 7), v.getUint16(at + 5)) : undefined;
      at += 2 + length;
    }
  }
  return undefined;
}

export function webpSize(bytes: Uint8Array): Size | undefined {
  if (bytes.length < 21) return undefined;
  const v = view(bytes);
  const chunk = text(bytes, 12, 4);
  if (chunk === 'VP8 ' && bytes.length >= 30) {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return undefined;
    return positive(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
  }
  if (chunk === 'VP8L' && bytes.length >= 25) {
    if (bytes[20] !== 0x2f) return undefined;
    const bits = v.getUint32(21, true);
    return positive((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (chunk === 'VP8X' && bytes.length >= 30) {
    const at = (offset: number): number => (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);
    return positive(at(24) + 1, at(27) + 1);
  }
  return undefined;
}

/** A WOFF2 header is 48 bytes and its length field is the file's own length. */
export function woff2Valid(bytes: Uint8Array): boolean {
  return bytes.length >= 48 && view(bytes).getUint32(8) === bytes.length;
}
