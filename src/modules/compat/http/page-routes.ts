// The merchant page and the files it loads (spec 13.1, 17). The page is a copy of
// nobel's `web/` and is served as it is: a closed list of files read at start,
// each declared as its own route (a wildcard is not a declared route), so no
// request can name a file that is not on the list. The page itself carries the
// policy computed from its own text (application/page-policy.ts).
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { brandedPage, pagePolicy } from '../application/page-policy.ts';

export interface MerchantPageOptions {
  /** The folder holding `index.html` (apps/web). */
  readonly webRoot: string;
  /** Origins the preview frame may load. */
  readonly frameSources?: readonly string[];
  /** The brand written on the root element (`data-brand`). */
  readonly brand?: string;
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
 * The addresses the page's links carry from nobel, which would otherwise answer 404 (audit 19). The policies live
 * on the platform's own pages, for good. The guide, support and pricing pages Arabfy has not made go home, and
 * only for now (a 302), so no browser remembers the move after the page exists.
 */
const MOVED: Readonly<Record<string, { readonly to: string; readonly status: 301 | 302 }>> = {
  '/terms': { to: '/legal/terms', status: 301 },
  '/privacy': { to: '/legal/privacy', status: 301 },
  '/refund': { to: '/legal/terms', status: 301 },
  '/guide': { to: '/', status: 302 },
  '/support': { to: '/', status: 302 },
  '/pricing': { to: '/', status: 302 },
};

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

function send(reply: FastifyReply, ifNoneMatch: string | undefined, file: Served, extra: Readonly<Record<string, string>> = {}): FastifyReply {
  void reply.header('etag', file.etag).header('cache-control', file.cache).header('x-content-type-options', 'nosniff');
  for (const [name, value] of Object.entries(extra)) void reply.header(name, value);
  if (ifNoneMatch === file.etag) return reply.code(304).send();
  return reply.type(file.type).send(file.bytes);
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
      routes.get(path, { kind: 'public' }, ({ request, reply }) => send(reply, request.headers['if-none-match'], page, pageHeaders));
    }
    for (const [from, move] of Object.entries(MOVED)) {
      routes.get(from, { kind: 'public' }, ({ reply }) => reply.code(move.status).header('location', move.to).header('cache-control', move.status === 301 ? DAY : REVALIDATE).send());
    }
    for (const file of await loadAssets(options.webRoot)) {
      routes.get(file.path, { kind: 'public' }, ({ request, reply }) => send(reply, request.headers['if-none-match'], file));
    }
  };
}
