// The page an unknown path on the platform host answers (audit: `/nothing-here` gave raw JSON while `/support` gave
// the styled 404). The kernel's not-found handler asks this for every unmatched request; it answers only for what a
// person's browser could have typed on the platform host. The API, the asset folders and every other host keep the
// kernel's own answer.
import type { FastifyRequest } from 'fastify';
import { classifyHost, normalizeHostHeader, type HostConfig } from '../../../kernel/http/hosts.ts';
import type { NotFoundPage } from '../../../kernel/http/error-handler.ts';
import { notFoundPageHtml, SITE_CSP } from '../application/site-pages.ts';
import { languageOf } from './page-routes.ts';

/** Where a missing file is a missing file, not a page: the folders the platform host serves files from. */
const NOT_PAGES = ['/api', '/v1', '/panel/assets', '/admin/assets', '/_fonts', '/fonts', '/brand', '/i18n', '/example-previews'] as const;

function pathOf(url: string): string {
  const cut = url.search(/[?#]/u);
  return cut === -1 ? url : url.slice(0, cut);
}

function underFolder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** A browser asks for a page with «text/html» (or takes anything); a client that names only JSON gets JSON. */
function wantsHtml(accept: string | undefined): boolean {
  if (accept === undefined || accept.trim() === '') return true;
  const kinds = accept.toLowerCase();
  return kinds.includes('text/html') || kinds.includes('*/*');
}

export function platformNotFound(hosts: HostConfig): (request: FastifyRequest) => NotFoundPage | undefined {
  return (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return undefined;
    if (classifyHost(normalizeHostHeader(request.headers.host), hosts).kind !== 'platform') return undefined;
    const path = pathOf(request.url);
    if (NOT_PAGES.some((folder) => underFolder(path, folder))) return undefined;
    if (!wantsHtml(request.headers.accept)) return undefined;
    return {
      html: notFoundPageHtml(languageOf(request.url, request.headers['accept-language'])),
      headers: {
        'content-security-policy': SITE_CSP,
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'cache-control': 'no-cache',
        vary: 'accept-language',
      },
    };
  };
}
