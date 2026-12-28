// The affiliate link on the store hosts (spec 18.14): `?ref=<code>` on any page sets a first-party cookie for the store's
// number of days (the last link followed wins) and counts the visit; starting a checkout ties the cart to that affiliate,
// and the order made of the cart takes it.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildSetCookie, HOST_PREFIX } from '../../../kernel/http/cookies.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import type { UrlConfig } from '../../../kernel/http/urls.ts';
import type { AffiliateService } from '../application/service.ts';

export interface AffiliateHookDeps {
  readonly affiliates: Pick<AffiliateService, 'visit' | 'attachCart'>;
  readonly stores: { resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined> };
  readonly urls: UrlConfig;
  readonly warn: (event: string, fields: Record<string, string>) => void;
}

const REF = /^[a-z0-9_-]{3,32}$/u;

function cookie(request: FastifyRequest, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === `${HOST_PREFIX}${name}`) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The code and the second the link was followed, as the cookie keeps them. */
function remembered(request: FastifyRequest): { readonly code: string; readonly seenAt: Date } | undefined {
  const [code = '', seconds = ''] = (cookie(request, 'ref') ?? '').split('.');
  return REF.test(code) && /^\d{1,11}$/u.test(seconds) ? { code, seenAt: new Date(Number(seconds) * 1000) } : undefined;
}

export function installAffiliateLinks(app: FastifyInstance, deps: AffiliateHookDeps): void {
  app.addHook('onRequest', async (request, reply) => {
    const path = request.url.split('?')[0] ?? '';
    const starting = request.method === 'POST' && path === '/checkout';
    const query: unknown = request.query;
    const raw = request.method === 'GET' && typeof query === 'object' && query !== null ? Reflect.get(query, 'ref') : undefined;
    const ref = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    const known = starting ? remembered(request) : undefined;
    const cart = starting ? cookie(request, 'cart') : undefined;
    if (!REF.test(ref) && (known === undefined || cart === undefined)) return;
    // Attribution never stands between a shopper and the page.
    try {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store') return;
      const store = await deps.stores.resolve(host.subdomain);
      if (store === undefined || store.status !== 'active') return;
      if (known !== undefined && cart !== undefined) {
        await deps.affiliates.attachCart(store.id, createHash('sha256').update(cart).digest('hex'), known.code, known.seenAt);
        return;
      }
      // A reload of the same link is one visit.
      const visit = await deps.affiliates.visit(store.id, ref, remembered(request)?.code !== ref);
      if (visit === undefined) return;
      const value = `${ref}.${Math.floor(Date.now() / 1000)}`;
      reply.header('set-cookie', buildSetCookie({ kind: 'cart', name: 'ref', value, maxAgeSeconds: visit.cookieDays * 86_400 }).value);
    } catch (error) {
      deps.warn('affiliates.link_failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
  });
}
