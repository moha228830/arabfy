// The pixel routes (spec 18.16): the merchant's consent switch, and on the stores' listener the script, the frame that carries
// the tag for the checkout host's pages, and the claim of a purchase. The checkout host's addresses hold the order's secret
// token, so no provider's library runs there: the frame runs them on the store's own address, and its claim names the order
// by a one-way digest of the token, never the token.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { addPolicySources, setStorefrontHeaders, storefrontCsp } from '../../../kernel/http/storefront-headers.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import { checkoutOrigin, storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { PixelsService } from '../application/service.ts';
import { PIXEL_CLAIM_PATH, PIXEL_FRAME_PATH, PIXEL_SCRIPT_PATH, pixelTag, type PageEvent } from '../application/service.ts';
import { PIXEL_SCRIPT } from './script.ts';

const SETTINGS = z.strictObject({ cookieBanner: z.boolean() });
const CLAIM = z.strictObject({ c: z.string().min(1).max(100) });
const FRAME = z.object({
  l: z.enum(['ar', 'en']).default('ar'),
  p: z.enum(['checkout', 'thanks', 'other']).default('other'),
  v: z.coerce.number().nonnegative().max(1e13).optional(),
  c: z.string().regex(/^[A-Z]{3}$/u).optional(),
  o: z.string().max(100).optional(),
});
const BASE = '/v1/stores/:storeId/marketing/pixels';

export function pixelRoutes({ pixels }: { readonly pixels: Pick<PixelsService, 'getSettings' | 'saveSettings'> }): RoutePlugin {
  return (routes) => {
    routes.get(BASE, { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' }, ({ actor }) => pixels.getSettings(actor));
    routes.put(BASE, { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' }, ({ actor, request }) => pixels.saveSettings(actor, parseInput(SETTINGS, request.body)));
  };
}

export interface PixelDoorDeps {
  readonly pixels: Pick<PixelsService, 'claimPurchase' | 'forStore'>;
  readonly stores: { resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined> };
  readonly urls: UrlConfig;
  readonly warn: (event: string, fields: { readonly error: string }) => void;
}

/** The event a frame was asked for, from its address. Nothing personal can be in it: the fields are a page kind, an amount and a claim. */
function frameEvent(query: z.infer<typeof FRAME>): PageEvent {
  if (query.p === 'thanks' && query.o !== undefined) return { page: 'thanks', order: { claim: query.o } };
  if (query.p === 'checkout' && query.c !== undefined) return { page: 'checkout', checkout: { value: query.v, currency: query.c } };
  return { page: 'other' };
}

/** The stores' listener: the script (any store host and the checkout host), and the frame and the claim (a store's own host). */
export function pixelDoors(deps: PixelDoorDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 1024 }, (_request, body, done) => done(null, body));
    app.addHook('onSend', async (_request, reply, payload) => {
      const own = reply.getHeader('content-security-policy');
      setStorefrontHeaders(reply, deps.urls, typeof own === 'string' ? own : undefined);
      return payload;
    });

    app.get(PIXEL_SCRIPT_PATH, (_request, reply) => reply.header('cache-control', 'public, max-age=3600').header('content-type', 'text/javascript; charset=utf-8').send(PIXEL_SCRIPT));

    app.get(PIXEL_FRAME_PATH, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      const query = FRAME.safeParse(request.query);
      const empty = (): FastifyReply => reply.header('content-type', 'text/html; charset=utf-8').send('<!doctype html><title></title>');
      if (host.kind !== 'store' || !query.success) return empty();
      try {
        const store = await deps.stores.resolve(host.subdomain);
        const found = store === undefined || store.status !== 'active' ? undefined : await deps.pixels.forStore(store.id);
        if (found === undefined) return empty();
        // Only the checkout host may hold this frame, and the providers' hosts are opened for this store only.
        const policy = addPolicySources(storefrontCsp(deps.urls).replace(/frame-ancestors [^;]+/u, `frame-ancestors ${checkoutOrigin(deps.urls)}`), found.sources);
        const tag = pixelTag(found, frameEvent(query.data), { language: query.data.l, subdomain: host.subdomain, cookieDomain: deps.urls.storesDomain.replace(/:\d+$/u, ''), frame: true });
        return reply.header('content-security-policy', policy).header('content-type', 'text/html; charset=utf-8').send(`<!doctype html><html lang="${query.data.l}"><head><meta charset="utf-8"><title></title>${tag}</head><body></body></html>`);
      } catch (error) {
        deps.warn('pixels.frame_failed', { error: error instanceof Error ? error.name : 'unknown' });
        return empty();
      }
    });

    app.post(PIXEL_CLAIM_PATH, { bodyLimit: 1024 }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' || fromOtherSite(request, storeOrigin(deps.urls, host.subdomain))) return reply.code(204).send();
      let body: unknown;
      try {
        body = JSON.parse(typeof request.body === 'string' ? request.body : '');
      } catch {
        return reply.code(204).send();
      }
      const claim = CLAIM.safeParse(body);
      if (!claim.success) return reply.code(204).send();
      try {
        const store = await deps.stores.resolve(host.subdomain);
        const purchase = store === undefined || store.status !== 'active' ? undefined : await deps.pixels.claimPurchase(store.id, claim.data.c);
        return purchase === undefined ? reply.code(204).send() : reply.code(200).send(purchase);
      } catch (error) {
        deps.warn('pixels.claim_failed', { error: error instanceof Error ? error.name : 'unknown' });
        return reply.code(204).send();
      }
    });
  };
}
