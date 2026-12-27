// What the shopper does with the cart is counted from the server's own doors (spec 18.11, TRF-7): a successful add to
// the cart and a checkout that starts are read off the answer, never off the browser. The cart keeps the session it was
// made in, so the events and the order go to that session.
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HOST_PREFIX } from '../../../kernel/http/cookies.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { checkoutOrigin, storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { TrafficRecorder } from '../application/record.ts';
import type { StoreLookup } from './storefront-routes.ts';

export interface CommerceHookDeps {
  readonly recorder: TrafficRecorder;
  readonly stores: StoreLookup;
  readonly urls: UrlConfig;
  readonly warn: (event: string, fields: { readonly error: string }) => void;
}

const COOKIE = `${HOST_PREFIX}cart`;

function cookieIn(header: string | undefined): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** The token the cart is under now: the one the answer sets, else the one the request carried. */
function tokenOf(request: FastifyRequest, reply: FastifyReply): string | undefined {
  const set = reply.getHeader('set-cookie');
  const all = Array.isArray(set) ? set : typeof set === 'string' ? [set] : [];
  for (const cookie of all) {
    const value = cookieIn(cookie);
    if (value !== undefined && value !== '') return value;
  }
  return cookieIn(request.headers.cookie);
}

/** The variant the add named: the form's `id` field, as text, a list or JSON. */
function variantOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const id: unknown = Reflect.get(body, 'id');
  const first: unknown = Array.isArray(id) ? id[0] : id;
  return typeof first === 'string' && /^[0-9a-fA-F-]{36}$/u.test(first) ? first.toLowerCase() : undefined;
}

function kindOf(deps: CommerceHookDeps, request: FastifyRequest, reply: FastifyReply): 'cart_add' | 'checkout' | undefined {
  if (request.method !== 'POST') return undefined;
  const route = request.routeOptions.url;
  if (route === '/cart/add' && (reply.statusCode === 200 || reply.statusCode === 303)) return 'cart_add';
  if (route === '/checkout' && reply.statusCode === 303) {
    const location = reply.getHeader('location');
    if (typeof location === 'string' && location.startsWith(`${checkoutOrigin(deps.urls)}/c/`)) return 'checkout';
  }
  return undefined;
}

/** Put on the listener before its routes are registered, so it sees theirs. */
export function installCommerceCounting(app: FastifyInstance, deps: CommerceHookDeps): void {
  app.addHook('onSend', async (request, reply, payload) => {
    const kind = kindOf(deps, request, reply);
    if (kind === undefined) return payload;
    try {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      const token = tokenOf(request, reply);
      if (host.kind !== 'store' || token === undefined) return payload;
      const store = await deps.stores.resolve(host.subdomain);
      if (store === undefined || store.status !== 'active') return payload;
      const visit = {
        storeId: store.id,
        ip: request.ip,
        userAgent: request.headers['user-agent'] ?? '',
        host: new URL(storeOrigin(deps.urls, host.subdomain)).hostname,
        // The hash the cart is kept by (checkout's own), never the token.
        cartTokenHash: createHash('sha256').update(token).digest('hex'),
      };
      if (kind === 'cart_add') await deps.recorder.cartAdd({ ...visit, variantId: variantOf(request.body) });
      else await deps.recorder.checkout(visit);
    } catch (error) {
      // Counting never changes the answer the shopper gets.
      deps.warn('traffic.record_failed', { error: error instanceof Error ? error.name : 'unknown' });
    }
    return payload;
  });
}
