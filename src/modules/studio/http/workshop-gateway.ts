// The workshop gateway (spec §5.4, §12.5, §12.6): the one public door an E2B workshop uses.
//
// A Docker workshop reaches the relay and the tool door over a private network. An E2B
// workshop is a machine on the internet, so the same two doors are also served here, on the
// platform's own address, under two prefixes the reverse proxy forwards to this listener:
//
//   https://<platform host>/_workshop/relay/v1/...   the model relay
//   https://<platform host>/_workshop/tools/...      the tool door
//
// Nothing is weaker than on the private network. The doors are the very same plugins, so
// every call is checked AFRESH against the job token (one job, short-lived, refused once the
// job ended, was stopped, or waits for the merchant). On top of that the gateway answers
// only the platform's host: any other Host (the admin host, a store's host, an address, a
// missing header) is a plain 404 before a token is read, so a request for a store host
// that the proxy forwarded here by mistake gets nothing, and the answer tells nothing about
// tokens. It is a listener of its own, never part of the app or the storefront.
import type { FastifyPluginAsync } from 'fastify';
import type { Relay } from '../application/relay/index.ts';
import type { JobTokenVerifier, ToolAudit, ToolDoor } from '../application/tools/index.ts';
import { relayRoutes } from './relay-routes.ts';
import { toolsRoutes } from './tools-routes.ts';

export const GATEWAY_RELAY_PREFIX = '/_workshop/relay/v1';
export const GATEWAY_TOOLS_PREFIX = '/_workshop/tools';

export interface WorkshopGatewayDeps {
  /** The only host name the gateway answers: the platform's, from WORKSHOP_PUBLIC_BASE_URL. */
  readonly host: string;
  readonly relay: Relay;
  readonly verifier: JobTokenVerifier;
  readonly door: ToolDoor;
  readonly audit: ToolAudit;
}

/** The host name of a Host header: lowercase, without a port. Anything that is not a plain name is ''. */
function hostName(header: string | undefined): string {
  if (header === undefined) return '';
  const name = header.trim().toLowerCase().replace(/:\d{1,5}$/u, '');
  return /^[a-z0-9.-]+$/u.test(name) ? name.replace(/\.$/u, '') : '';
}

export function workshopGateway(deps: WorkshopGatewayDeps): FastifyPluginAsync {
  const allowed = hostName(deps.host);
  if (allowed === '') throw new Error(`the gateway host is not a plain host name: ${deps.host}`);
  return async (app) => {
    // Added before the routes, so it covers every route and every unknown path below.
    app.addHook('onRequest', (request, reply, done) => {
      reply.header('cache-control', 'no-store');
      if (hostName(request.headers.host) === allowed) {
        done();
        return;
      }
      void reply.code(404).send({ error: { code: 'not_found', message: 'No such route.' } });
    });
    app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: { code: 'not_found', message: 'No such route.' } }));
    await app.register(relayRoutes({ relay: deps.relay }), { prefix: GATEWAY_RELAY_PREFIX });
    await app.register(toolsRoutes({ verifier: deps.verifier, door: deps.door, audit: deps.audit }), { prefix: GATEWAY_TOOLS_PREFIX });
  };
}
