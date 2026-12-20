// The admin console's page and its files, served at /admin/ on the admin host only, from the build in
// apps/admin/dist. A closed list read at start, each file its own declared route, under a policy with no
// inline script and no inline style (the server refuses to run with a build that needs either). A request
// that reaches another host gets the same "no such route" a made-up path gets.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../../kernel/errors.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';

export interface AdminPageOptions {
  /** The folder `pnpm build:admin` writes (apps/admin/dist). */
  readonly distRoot: string;
  readonly urls: UrlConfig;
}

interface Served {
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
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};
const etagOf = (bytes: Buffer): string => `"${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}"`;
const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

export const ADMIN_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'none'",
].join('; ');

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

function inlineProblem(html: string): string | undefined {
  if (/<script\b(?![^>]*\bsrc\s*=)/iu.test(html)) return 'an inline script';
  if (/<style\b/iu.test(html)) return 'an inline style element';
  if (/\sstyle\s*=/iu.test(html)) return 'a style attribute';
  if (/\son[a-z]+\s*=/iu.test(html)) return 'an inline event handler';
  return undefined;
}

export function adminPage({ distRoot, urls }: AdminPageOptions): RoutePlugin {
  const onlyAdminHost = (request: FastifyRequest): void => {
    if (classifyHost(normalizeHostHeader(request.headers.host), urls).kind !== 'admin') throw new AppError('not_found', 'route.not_found');
  };
  return async (routes) => {
    const html = await readFile(join(distRoot, 'index.html'), 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new Error(`adminPage: no build in ${distRoot}; run pnpm build:admin first`);
      throw error;
    });
    const problem = inlineProblem(html);
    if (problem !== undefined) throw new Error(`adminPage: index.html has ${problem}, which the policy forbids; fix the build`);

    const send = (request: FastifyRequest, reply: FastifyReply, file: Served, extra: Readonly<Record<string, string>> = {}): FastifyReply => {
      onlyAdminHost(request);
      void reply.header('etag', file.etag).header('cache-control', file.cache).header('x-content-type-options', 'nosniff');
      for (const [name, value] of Object.entries(extra)) void reply.header(name, value);
      if (request.headers['if-none-match'] === file.etag) return reply.code(304).send();
      return reply.type(file.type).send(file.bytes);
    };

    const bytes = Buffer.from(html, 'utf8');
    const page: Served = { bytes, type: 'text/html; charset=utf-8', cache: 'no-cache', etag: etagOf(bytes) };
    const headers = { 'content-security-policy': ADMIN_POLICY, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' };
    for (const path of ['/admin/', '/admin/index.html']) routes.get(path, { kind: 'public' }, ({ request, reply }) => send(request, reply, page, headers));
    routes.get('/admin', { kind: 'public' }, ({ request, reply }) => {
      onlyAdminHost(request);
      return reply.code(301).header('location', '/admin/').send();
    });
    for (const name of await filesUnder(distRoot, 'assets')) {
      const content = await readFile(join(distRoot, name));
      const file: Served = { bytes: content, type: TYPES[extensionOf(name)] ?? 'application/octet-stream', cache: 'public, max-age=31536000, immutable', etag: etagOf(content) };
      routes.get(`/admin/${name}`, { kind: 'public' }, ({ request, reply }) => send(request, reply, file));
    }
  };
}
