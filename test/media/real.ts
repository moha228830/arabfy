// Real pictures for the image-processing tests, made with sharp itself (the
// hand-built files of images.ts carry honest headers but no pixels, which is
// enough for the header rules and not for a decoder). A "photo" is a JPEG that
// carries what a phone puts in one: an EXIF block with the maker, the camera's
// orientation and a GPS position, an XMP packet and a JPEG comment.
import sharp from 'sharp';
import type { Metadata } from 'sharp';

/** Strings that must not survive an upload: each one is searched for in the stored bytes. */
export const SECRETS = {
  make: 'SECRET-MAKER-4242',
  xmp: 'SECRET-XMP-4242',
  comment: 'SECRET-COMMENT-4242',
} as const;

const XMP = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${SECRETS.xmp}</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`;

/** A left half of red and a right half of blue: the orientation of a picture can be read off its pixels. */
async function halves(width: number, height: number): Promise<Buffer> {
  const half = async (r: number, b: number): Promise<Buffer> => sharp({ create: { width: width / 2, height, channels: 3, background: { r, g: 0, b } } }).raw().toBuffer();
  const [left, right] = [await half(255, 0), await half(0, 255)];
  const stride = (width / 2) * 3;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) rows.push(left.subarray(y * stride, (y + 1) * stride), right.subarray(y * stride, (y + 1) * stride));
  return Buffer.concat(rows);
}

/** A JPEG comment segment (COM) put right after the start-of-image marker. */
function withComment(jpeg: Buffer, text: string): Buffer {
  const body = Buffer.from(text, 'latin1');
  const segment = Buffer.concat([Buffer.from([0xff, 0xfe, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

export interface PhotoOptions {
  readonly width?: number;
  readonly height?: number;
  /** The EXIF orientation tag, 1 to 8. */
  readonly orientation?: number;
}

/** A JPEG as a phone writes it: pixels stored sideways when `orientation` says so, and metadata everywhere. */
export async function photo({ width = 64, height = 32, orientation = 1 }: PhotoOptions = {}): Promise<Uint8Array> {
  const encoded = await sharp(await halves(width, height), { raw: { width, height, channels: 3 } })
    .jpeg({ quality: 95 })
    .withExif({
      IFD0: { Make: SECRETS.make, Orientation: String(orientation) },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '30/1 3/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '31/1 14/1 0/1' },
    })
    .withMetadata({ orientation })
    .withXmp(XMP)
    .toBuffer();
  return new Uint8Array(withComment(encoded, SECRETS.comment));
}

export type RasterFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'gif';

/** A plain picture of a format: a gradient with some texture, so a re-encode has something to keep. */
export async function picture(format: RasterFormat, width = 48, height = 32, options: { readonly alpha?: boolean; readonly lossless?: boolean; readonly bare?: boolean } = {}): Promise<Uint8Array> {
  const channels = options.alpha === true ? 4 : 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * channels;
      raw[at] = (x * 255) / width;
      raw[at + 1] = (y * 255) / height;
      raw[at + 2] = (x * 7 + y * 13) % 256;
      if (channels === 4) raw[at + 3] = 64 + ((x + y) % 192);
    }
  }
  const source = sharp(raw, { raw: { width, height, channels } });
  const base = options.bare === true ? source : source.withExif({ IFD0: { Make: SECRETS.make } });
  if (format === 'jpeg') return new Uint8Array(await base.jpeg({ quality: 90 }).toBuffer());
  if (format === 'png') return new Uint8Array(await base.png().toBuffer());
  if (format === 'webp') return new Uint8Array(await base.webp(options.lossless === true ? { lossless: true } : { quality: 90 }).toBuffer());
  if (format === 'avif') return new Uint8Array(await base.avif({ quality: 60, effort: 2 }).toBuffer());
  return new Uint8Array(await base.gif().toBuffer());
}

/** A GIF of two frames: refused, because a still copy would silently drop the animation. */
const redFrame = (r: number): Promise<Buffer> => sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 0, b: 0 } } }).png().toBuffer();

export async function animatedGif(): Promise<Uint8Array> {
  const frames = [await redFrame(255), await redFrame(0)];
  return new Uint8Array(await sharp(frames, { join: { animated: true } }).gif({ loop: 0, delay: [100, 100] }).toBuffer());
}

/** The decoded facts of some bytes: what the tests read the stored picture with. */
export async function inspect(bytes: Uint8Array): Promise<Metadata> {
  return sharp(bytes).metadata();
}

/** The pixels as RGB(A) bytes, to compare a lossless re-encode with its source. */
export async function pixels(bytes: Uint8Array): Promise<{ readonly data: Buffer; readonly width: number; readonly height: number; readonly channels: number }> {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

export const contains = (bytes: Uint8Array, text: string): boolean => Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));
