// Sends a file the browser can take packed (spec 17). The pages and scripts the platform serves are most of what a
// visitor downloads, and they are the same bytes whether packed or not: only the encoding differs, with an etag of its
// own per encoding so a cache never mixes them. A file is packed on first use and kept (the files of a closed list do
// not change while the program runs). Fonts and pictures are already packed and go as they are.
import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { FastifyReply } from 'fastify';

/** A file of a closed list: its bytes, how it is typed and cached, and the etag of the unpacked bytes. */
export interface PackableFile {
  readonly bytes: Buffer;
  readonly type: string;
  readonly cache: string;
  readonly etag: string;
}

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);
const COMPRESSIBLE = /^(?:text\/|application\/json)/u;
type Packing = 'br' | 'gzip';
/** What each file became under each packing, made on first use and kept. */
// disposable-cache: a speed-up: compressed bytes of an immutable file, remade from the file on a miss
const packed = new WeakMap<PackableFile, Map<Packing, Promise<Buffer | undefined>>>();

/** The packing a browser asked for that this file is worth sending in: Brotli before gzip, nothing for fonts and images. */
function packingFor(file: PackableFile, acceptEncoding: string | undefined): Packing | undefined {
  if (!COMPRESSIBLE.test(file.type) || acceptEncoding === undefined) return undefined;
  const accepted = new Set(acceptEncoding.split(',').map((part) => (part.split(';')[0] ?? '').trim().toLowerCase()));
  if (accepted.has('br')) return 'br';
  return accepted.has('gzip') ? 'gzip' : undefined;
}

function packedBytes(file: PackableFile, packing: Packing): Promise<Buffer | undefined> {
  let made = packed.get(file);
  if (made === undefined) packed.set(file, (made = new Map()));
  let bytes = made.get(packing);
  if (bytes === undefined) {
    const work =
      packing === 'br'
        ? brotli(file.bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: file.bytes.length } })
        : gzipped(file.bytes, { level: 9 });
    // Kept only when it is smaller: a few bytes of text are not worth the header.
    bytes = work.then((out) => (out.length < file.bytes.length ? out : undefined));
    made.set(packing, bytes);
  }
  return bytes;
}

/** Sends `file` as the request's browser can take it; a matching `If-None-Match` for the packing chosen is a 304. */
export async function sendPacked(
  reply: FastifyReply,
  request: { readonly headers: Readonly<Record<string, string | string[] | undefined>> },
  file: PackableFile,
  extra: Readonly<Record<string, string>> = {},
): Promise<FastifyReply> {
  const accept = request.headers['accept-encoding'];
  const packing = packingFor(file, Array.isArray(accept) ? accept.join(',') : accept);
  const body = packing === undefined ? undefined : await packedBytes(file, packing);
  const etag = packing === undefined || body === undefined ? file.etag : `${file.etag.slice(0, -1)}-${packing}"`;
  void reply.header('etag', etag).header('cache-control', file.cache).header('x-content-type-options', 'nosniff');
  if (COMPRESSIBLE.test(file.type)) void reply.header('vary', 'accept-encoding');
  for (const [name, value] of Object.entries(extra)) void reply.header(name, value);
  if (request.headers['if-none-match'] === etag) return reply.code(304).send();
  if (packing !== undefined && body !== undefined) void reply.header('content-encoding', packing);
  return reply.type(file.type).send(body ?? file.bytes);
}
