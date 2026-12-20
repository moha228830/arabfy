// The store panel's page and its files (spec 4.2, 13.4, 17), served at /panel/ on the platform host from the
// build in apps/panel/dist. Like the merchant page this is a closed list read at start, each file its own
// declared route. The page carries a policy with no inline script and no inline style: the build is checked
// at start and the server refuses to run with one that needs either, so the policy is never loosened.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';

export interface PanelPageOptions {
  /** The folder `pnpm build:panel` writes (apps/panel/dist). */
  readonly distRoot: string;
  /** The origin pictures are served from (media.<stores domain>), the one origin besides its own the panel may load from. */
  readonly mediaOrigin?: string;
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
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};
const IMMUTABLE = 'public, max-age=31536000, immutable';
const REVALIDATE = 'no-cache';
const ORIGIN = /^https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/iu;

const etagOf = (bytes: Buffer): string => `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

async function filesUnder(root: string, folder: string): Promise<readonly string[]> {
  const entries = await readdir(join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  const found: string[] = [];
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    const name = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...(await filesUnder(root, name)));
    else if (entry.isFile() && TYPES[extensionOf(entry.name)] !== undefined) found.push(name);
  }
  return found;
}

/** Why this page cannot be served under the policy, or undefined when it can. */
function inlineProblem(html: string): string | undefined {
  if (/<script\b(?![^>]*\bsrc\s*=)/iu.test(html)) return 'an inline script';
  if (/<style\b/iu.test(html)) return 'an inline style element';
  if (/\sstyle\s*=/iu.test(html)) return 'a style attribute';
  if (/\son[a-z]+\s*=/iu.test(html)) return 'an inline event handler';
  return undefined;
}

export function panelPolicy(mediaOrigin: string | undefined): string {
  const images = ["'self'", 'data:', 'blob:', ...(mediaOrigin === undefined ? [] : [mediaOrigin])].join(' ');
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    `img-src ${images}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "form-action 'none'",
  ].join('; ');
}

function send(reply: FastifyReply, ifNoneMatch: string | undefined, file: Served, extra: Readonly<Record<string, string>> = {}): FastifyReply {
  void reply.header('etag', file.etag).header('cache-control', file.cache).header('x-content-type-options', 'nosniff');
  for (const [name, value] of Object.entries(extra)) void reply.header(name, value);
  if (ifNoneMatch === file.etag) return reply.code(304).send();
  return reply.type(file.type).send(file.bytes);
}

export function panelPage(options: PanelPageOptions): RoutePlugin {
  return async (routes) => {
    if (options.mediaOrigin !== undefined && !ORIGIN.test(options.mediaOrigin)) {
      throw new Error(`panelPage: mediaOrigin must be a bare origin such as https://media.example.com, got ${JSON.stringify(options.mediaOrigin)}`);
    }
    const policy = panelPolicy(options.mediaOrigin);
    const html = await readFile(join(options.distRoot, 'index.html'), 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error(`panelPage: no build in ${options.distRoot}; run pnpm build:panel first`);
      throw error;
    });
    const problem = inlineProblem(html);
    if (problem !== undefined) throw new Error(`panelPage: index.html has ${problem}, which the policy forbids (inline code is never allowed); fix the build`);

    const bytes = Buffer.from(html, 'utf8');
    const page: Served = { path: '/panel/', bytes, type: 'text/html; charset=utf-8', cache: REVALIDATE, etag: etagOf(bytes) };
    const pageHeaders = { 'content-security-policy': policy, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
    for (const path of ['/panel/', '/panel/index.html']) {
      routes.get(path, { kind: 'public' }, ({ request, reply }) => send(reply, request.headers['if-none-match'], page, pageHeaders));
    }
    routes.get('/panel', { kind: 'public' }, ({ reply }) => reply.code(301).header('location', '/panel/').send());

    for (const name of await filesUnder(options.distRoot, 'assets')) {
      const content = await readFile(join(options.distRoot, name));
      const file: Served = { path: `/panel/${name}`, bytes: content, type: TYPES[extensionOf(name)] ?? 'application/octet-stream', cache: IMMUTABLE, etag: etagOf(content) };
      routes.get(file.path, { kind: 'public' }, ({ request, reply }) => send(reply, request.headers['if-none-match'], file));
    }
  };
}
