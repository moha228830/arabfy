// The store host's two visit doors (spec 18.11): the static script and the beacon it sends. Only a real store address of
// a store that is open is counted: a preview, the editor's preview included, makes no hit. The beacon's answer is the
// same whatever happens, so it tells a caller nothing.
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import { storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { TrafficRecorder } from '../application/record.ts';
import { parseBeaconBody } from '../application/beacon.ts';
import { BEACON_SCRIPT, HIT_PATH, SCRIPT_PATH } from './beacon-script.ts';

export interface StoreLookup {
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}

export interface VisitRoutesDeps {
  readonly recorder: TrafficRecorder;
  readonly stores: StoreLookup;
  readonly urls: UrlConfig;
  /** Told a failure by name only, never its words or the visitor. */
  readonly warn: (event: string, fields: { readonly error: string }) => void;
}

const BODY_LIMIT_BYTES = 2048;

export function visitRoutes(deps: VisitRoutesDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    // `sendBeacon` sends text; the body is read as text whatever it calls itself.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'string', bodyLimit: BODY_LIMIT_BYTES }, (_request, body, done) => done(null, body));

    app.addHook('onSend', async (_request, reply, payload) => {
      setStorefrontHeaders(reply, deps.urls);
      return payload;
    });

    app.get(SCRIPT_PATH, (_request, reply) =>
      reply.header('cache-control', 'public, max-age=3600').header('content-type', 'text/javascript; charset=utf-8').send(BEACON_SCRIPT),
    );

    app.post(HIT_PATH, { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' || fromOtherSite(request, storeOrigin(deps.urls, host.subdomain))) return reply.code(204).send();
      const beacon = typeof request.body === 'string' ? parseBeaconBody(request.body) : undefined;
      if (beacon === undefined) return reply.code(204).send();
      try {
        const store = await deps.stores.resolve(host.subdomain);
        if (store !== undefined && store.status === 'active') {
          await deps.recorder.view({ storeId: store.id, ip: request.ip, userAgent: request.headers['user-agent'] ?? '', host: new URL(storeOrigin(deps.urls, host.subdomain)).hostname }, beacon);
        }
      } catch (error) {
        deps.warn('traffic.record_failed', { error: error instanceof Error ? error.name : 'unknown' });
      }
      return reply.code(204).send();
    });
  };
}
