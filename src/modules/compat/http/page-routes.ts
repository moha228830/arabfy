// The merchant page and the files it loads (spec 13.1, 17). The page is a copy of
// nobel's `web/` and is served as it is: a closed list of files read at start,
// each declared as its own route (a wildcard is not a declared route), so no
// request can name a file that is not on the list. The page itself carries the
// policy computed from its own text (application/page-policy.ts).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import type { FastifyReply } from 'fastify';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { brandedPage, pagePolicy } from '../application/page-policy.ts';
import { guidePageHtml, notFoundPageHtml, SITE_CSP, type SiteLanguage } from '../application/site-pages.ts';

export interface MerchantPageOptions {
  /** The folder holding `index.html` (apps/web). */
  readonly webRoot: string;
  /** Origins the preview frame may load. */
  readonly frameSources?: readonly string[];
  /** The brand written on the root element (`data-brand`). */
  readonly brand?: string;
  /**
   * The platform's font folder (themes/_fonts), served at /_fonts/ on the page's own host: the start form draws its
   * font samples from it, which the page's policy (font-src 'self') allows and an outside font host it does not.
   */
  readonly platformFonts?: { read(file: string): Promise<{ readonly body: Buffer; readonly contentType: string } | undefined> };
}

interface Served {
  readonly path: string;
  readonly bytes: Buffer;
  readonly type: string;
  readonly cache: string;
  readonly etag: string;
}

const TYPES: Readonly<Record<string, string>> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  woff2: 'font/woff2',
  png: 'image/png',
};
const WEEK = 'public, max-age=604800';
const DAY = 'public, max-age=86400';
const REVALIDATE = 'no-cache';

// Files of the folder that belong to other pages (the operator's, the guide) or to no page.
const NOT_THIS_PAGE = /^(?:super.*|guide.*|admin-mfa\.js)$/u;
const SUBFOLDERS: Readonly<Record<string, { readonly extension: string; readonly cache: string }>> = {
  fonts: { extension: 'woff2', cache: WEEK },
  brand: { extension: 'png', cache: DAY },
  i18n: { extension: 'js', cache: REVALIDATE },
};

/**
 * The addresses the page's links carry from nobel (audit 19). The policies live on the platform's own pages, for
 * good (the language asked for with `?lang=` goes with the visitor). `/guide` is a page of Arabfy's own, and
 * `/support` and `/pricing`, which nobel has no page for and the page never links, answer a clean 404 page.
 */
const MOVED: Readonly<Record<string, string>> = {
  '/terms': '/legal/terms',
  '/privacy': '/legal/privacy',
  '/refund': '/legal/refund',
};
const LOST = ['/support', '/pricing'] as const;

function languageOf(url: string, acceptLanguage: string | undefined): SiteLanguage {
  const asked = new URL(url, 'http://page.invalid').searchParams.get('lang');
  if (asked === 'ar' || asked === 'en') return asked;
  const header = (acceptLanguage ?? '').toLowerCase();
  const ar = header.indexOf('ar');
  const en = header.indexOf('en');
  return en !== -1 && (ar === -1 || en < ar) ? 'en' : 'ar';
}

function sitePage(reply: FastifyReply, status: number, html: string): FastifyReply {
  return reply
    .code(status)
    .type('text/html; charset=utf-8')
    .header('content-security-policy', SITE_CSP)
    .header('x-content-type-options', 'nosniff')
    .header('x-frame-options', 'DENY')
    .header('referrer-policy', 'no-referrer')
    .header('cache-control', REVALIDATE)
    .header('vary', 'accept-language')
    .send(html);
}

function etagOf(bytes: Buffer): string {
  return `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
}

function extensionOf(name: string): string {
  return name.slice(name.lastIndexOf('.') + 1);
}

async function assetsIn(root: string, folder: string, extension: string, cache: string): Promise<Served[]> {
  const prefix = folder === '' ? '' : `${folder}/`;
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  const names = entries
    .filter((entry) => entry.isFile() && extensionOf(entry.name) === extension && !NOT_THIS_PAGE.test(entry.name))
    .map((entry) => entry.name)
    .toSorted();
  const type = TYPES[extension] ?? 'application/octet-stream';
  return Promise.all(
    names.map(async (name) => {
      const bytes = await readFile(join(root, folder, name));
      return { path: `/${prefix}${name}`, bytes, type, cache, etag: etagOf(bytes) };
    }),
  );
}

async function loadAssets(root: string): Promise<Served[]> {
  const parts = [
    assetsIn(root, '', 'js', REVALIDATE),
    assetsIn(root, '', 'css', REVALIDATE),
    ...Object.entries(SUBFOLDERS).map(([folder, rule]) => assetsIn(root, folder, rule.extension, rule.cache)),
  ];
  return (await Promise.all(parts)).flat();
}

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);
const COMPRESSIBLE = /^(?:text\/|application\/json)/u;
type Packing = 'br' | 'gzip';
/** What each file became under each packing, made on first use and kept: the page's files do not change while it runs. */
const packed = new WeakMap<Served, Map<Packing, Promise<Buffer | undefined>>>();

/** The packing a browser asked for that this file is worth sending in: Brotli before gzip, nothing for fonts and images. */
function packingFor(file: Served, acceptEncoding: string | undefined): Packing | undefined {
  if (!COMPRESSIBLE.test(file.type) || acceptEncoding === undefined) return undefined;
  const accepted = new Set(acceptEncoding.split(',').map((part) => (part.split(';')[0] ?? '').trim().toLowerCase()));
  if (accepted.has('br')) return 'br';
  return accepted.has('gzip') ? 'gzip' : undefined;
}

function packedBytes(file: Served, packing: Packing): Promise<Buffer | undefined> {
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

/**
 * Sends a file as the browser can take it. The text the page loads is most of its weight (the English catalogues
 * alone are 0.85 MB, audit 22), and it is the same bytes either way: only the packing differs, with an etag of its
 * own so a cache never mixes the two.
 */
async function send(
  reply: FastifyReply,
  request: { readonly headers: Readonly<Record<string, string | string[] | undefined>> },
  file: Served,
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

export function merchantPage(options: MerchantPageOptions): RoutePlugin {
  return async (routes) => {
    const html = brandedPage(await readFile(join(options.webRoot, 'index.html'), 'utf8'), options.brand);
    const page: Served = {
      path: '/',
      bytes: Buffer.from(html, 'utf8'),
      type: 'text/html; charset=utf-8',
      cache: REVALIDATE,
      etag: etagOf(Buffer.from(html, 'utf8')),
    };
    const policy = pagePolicy(html, options.frameSources === undefined ? {} : { frameSources: options.frameSources });
    const pageHeaders = { 'content-security-policy': policy, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
    for (const path of ['/', '/index.html']) {
      routes.get(path, { kind: 'public' }, ({ request, reply }) => send(reply, request, page, pageHeaders));
    }
    for (const [from, to] of Object.entries(MOVED)) {
      routes.get(from, { kind: 'public' }, ({ request, reply }) => {
        const english = new URL(request.url, 'http://page.invalid').searchParams.get('lang') === 'en';
        return reply.code(301).header('location', english ? `${to}?lang=en` : to).header('cache-control', DAY).send();
      });
    }
    routes.get('/guide', { kind: 'public' }, ({ request, reply }) => sitePage(reply, 200, guidePageHtml(languageOf(request.url, request.headers['accept-language']))));
    for (const lost of LOST) {
      routes.get(lost, { kind: 'public' }, ({ request, reply }) => sitePage(reply, 404, notFoundPageHtml(languageOf(request.url, request.headers['accept-language']))));
    }
    for (const file of await loadAssets(options.webRoot)) {
      routes.get(file.path, { kind: 'public' }, ({ request, reply }) => send(reply, request, file));
    }
    const fonts = options.platformFonts;
    if (fonts !== undefined) {
      // One file name, no folders: the font folder has none, and a path with a slash never matches this route.
      routes.get('/_fonts/:file', { kind: 'public' }, async ({ request, reply }) => {
        const params: unknown = request.params;
        const asked: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, 'file') : undefined;
        const name = typeof asked === 'string' ? asked : '';
        const file = await fonts.read(name);
        if (file === undefined) return reply.code(404).header('content-type', 'text/plain; charset=utf-8').send('Not found');
        return reply.code(200).header('content-type', file.contentType).header('cache-control', WEEK).send(file.body);
      });
    }
  };
}
