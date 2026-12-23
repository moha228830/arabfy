// The merchant page and the files it loads (spec 13.1, 17). The page is a copy of
// nobel's `web/` and is served as it is: a closed list of files read at start,
// each declared as its own route (a wildcard is not a declared route), so no
// request can name a file that is not on the list. The page itself carries the
// policy computed from its own text (application/page-policy.ts).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import { classifyHost, normalizeHostHeader, type HostConfig } from '../../../kernel/http/hosts.ts';
import { sendPacked } from '../../../kernel/http/packed-files.ts';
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
  /**
   * The platform's host names. With them, the admin's host does not offer the builder: a store's preview lets itself
   * be framed by the platform's own address only, so a builder opened on the admin's address shows every preview as
   * «refused to connect». The admin's root goes to the admin page instead.
   */
  readonly urls?: HostConfig;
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

export function languageOf(url: string, acceptLanguage: string | undefined): SiteLanguage {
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
      routes.get(path, { kind: 'public' }, ({ request, reply }) => {
        const onAdmin = options.urls !== undefined && classifyHost(normalizeHostHeader(request.headers.host), options.urls).kind === 'admin';
        return onAdmin ? reply.code(302).header('location', '/admin/').header('cache-control', 'no-store').send() : sendPacked(reply, request, page, pageHeaders);
      });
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
      routes.get(file.path, { kind: 'public' }, ({ request, reply }) => sendPacked(reply, request, file));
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
