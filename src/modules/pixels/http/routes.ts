// The pixel routes (spec 18.16): the merchant's consent switch, and on the stores' listener the script and the claim of a
// purchase. The claim is public: the order's tracking token, which only the shopper holds, is what it needs.
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import { checkoutOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { PixelsService } from '../application/service.ts';
import { PIXEL_CLAIM_PATH, PIXEL_SCRIPT_PATH } from '../application/service.ts';
import { PIXEL_SCRIPT } from './script.ts';

const SETTINGS = z.strictObject({ cookieBanner: z.boolean() });
const CLAIM = z.strictObject({ s: z.string().max(64), t: z.string().min(1).max(200) });
const BASE = '/v1/stores/:storeId/marketing/pixels';

export function pixelRoutes({ pixels }: { readonly pixels: Pick<PixelsService, 'getSettings' | 'saveSettings'> }): RoutePlugin {
  return (routes) => {
    routes.get(BASE, { kind: 'store', scope: 'read_marketing', storeParam: 'storeId' }, ({ actor }) => pixels.getSettings(actor));
    routes.put(BASE, { kind: 'store', scope: 'write_marketing', storeParam: 'storeId' }, ({ actor, request }) => pixels.saveSettings(actor, parseInput(SETTINGS, request.body)));
  };
}

export interface PixelDoorDeps {
  readonly pixels: Pick<PixelsService, 'claimPurchase'>;
  readonly stores: { resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined> };
  readonly urls: UrlConfig;
  readonly warn: (event: string, fields: { readonly error: string }) => void;
}

/** The stores' listener: the script (any store host and the checkout host) and the claim (the checkout host). */
export function pixelDoors(deps: PixelDoorDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string', bodyLimit: 1024 }, (_request, body, done) => done(null, body));
    app.addHook('onSend', async (_request, reply, payload) => {
      setStorefrontHeaders(reply, deps.urls);
      return payload;
    });

    app.get(PIXEL_SCRIPT_PATH, (_request, reply) => reply.header('cache-control', 'public, max-age=3600').header('content-type', 'text/javascript; charset=utf-8').send(PIXEL_SCRIPT));

    app.post(PIXEL_CLAIM_PATH, { bodyLimit: 1024 }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'checkout' || fromOtherSite(request, checkoutOrigin(deps.urls))) return reply.code(204).send();
      let body: unknown;
      try {
        body = JSON.parse(typeof request.body === 'string' ? request.body : '');
      } catch {
        return reply.code(204).send();
      }
      const claim = CLAIM.safeParse(body);
      if (!claim.success) return reply.code(204).send();
      try {
        const store = await deps.stores.resolve(claim.data.s);
        const purchase = store === undefined || store.status !== 'active' ? undefined : await deps.pixels.claimPurchase(store.id, claim.data.t);
        return purchase === undefined ? reply.code(204).send() : reply.code(200).send(purchase);
      } catch (error) {
        deps.warn('pixels.claim_failed', { error: error instanceof Error ? error.name : 'unknown' });
        return reply.code(204).send();
      }
    });
  };
}
