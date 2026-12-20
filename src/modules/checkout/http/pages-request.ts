// Reading what a request of the checkout host carries: the cart cookie, a path parameter, a query value, the
// urlencoded form. Nothing else of a request is ever read for these pages.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HOST_PREFIX } from '../../../kernel/http/cookies.ts';
import type { Fields } from './form-fields.ts';

const CART_COOKIE = `${HOST_PREFIX}cart`;
const BODY_LIMIT_BYTES = 16 * 1024;

export function cookieValue(header: string | undefined): string | undefined {
  for (const part of header?.split(';') ?? []) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === CART_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * Whether a form post comes from a page of another site. The pages of the checkout host send `Referrer-Policy:
 * no-referrer`, and a browser then writes `Origin: null` even on a post to its own origin, so a post is judged
 * by Sec-Fetch-Site when the browser sends it (it is `same-origin` or it is refused), and by an Origin that is
 * neither this host's nor `null` otherwise. The token in the address is the other half: a page of another site
 * does not know it.
 */
export function fromOtherSite(request: FastifyRequest, ownOrigin: string): boolean {
  const site = request.headers['sec-fetch-site'];
  if (typeof site === 'string') return site !== 'same-origin';
  const from = request.headers.origin;
  return from !== undefined && from !== 'null' && from !== ownOrigin;
}

export function escapeRegExp(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

export function queryText(request: FastifyRequest, name: string): string | undefined {
  const query: unknown = request.query;
  const value: unknown = typeof query === 'object' && query !== null ? Reflect.get(query, name) : undefined;
  return typeof value === 'string' ? value : undefined;
}

export function paramText(request: FastifyRequest, name: string): string {
  const params: unknown = request.params;
  const value: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
  return typeof value === 'string' ? value : '';
}

export function typedOf(fields: Fields, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, fields.first(name) ?? '']));
}

/** The urlencoded parser the forms of these pages need, for the plugin that is given. */
export function installFormParser(app: FastifyInstance): void {
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: BODY_LIMIT_BYTES }, (_request, body, done) => {
    const parsed = new Map<string, string[]>();
    for (const [key, value] of new URLSearchParams(typeof body === 'string' ? body : '')) parsed.set(key, [...(parsed.get(key) ?? []), value]);
    done(null, Object.fromEntries(parsed));
  });
}
