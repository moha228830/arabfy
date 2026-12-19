// The relay's HTTP edge (spec §12.6): a Fastify plugin with exactly two routes,
// POST /chat/completions and GET /models, both behind a job token sent as a
// Bearer. Every other path is a 404 and every other method on these two a 405.
// Errors always have the typed body the engine reads; nothing here ever sees the
// provider key.
import { Readable } from 'node:stream';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { Relay, RelayErrorBody, RelayResult } from '../application/relay/index.ts';

export interface RelayRoutesDeps {
  readonly relay: Relay;
}

/** A prompt well over the context limit is refused by the relay; this only stops absurd bodies at the parser. */
const BODY_LIMIT_BYTES = 8 * 1024 * 1024;

function bearer(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const match = /^Bearer\s+(\S+)$/iu.exec(header.trim());
  return match?.[1];
}

/** The status of an error the parser raised for a bad body (4xx), else 500. */
function clientStatus(error: unknown): number {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return 500;
  const status = error.statusCode;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : 500;
}

function plainError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  const body: RelayErrorBody = { error: { type: 'invalid_request', code, message, retryable: false } };
  return reply.code(status).header('cache-control', 'no-store').send(body);
}

function respond(reply: FastifyReply, result: RelayResult): FastifyReply {
  reply.header('cache-control', 'no-store');
  if (result.kind === 'error') {
    if (result.retryAfterSeconds !== undefined) reply.header('retry-after', String(result.retryAfterSeconds));
    if (result.status === 401) reply.header('www-authenticate', 'Bearer');
    return reply.code(result.status).send(result.body);
  }
  if (result.kind === 'json') return reply.code(result.status).send(result.body);
  // Readable.from ends the generator (and so settles the ledger row) if the client goes away.
  reply.header('content-type', 'text/event-stream; charset=utf-8').header('x-accel-buffering', 'no');
  return reply.code(result.status).send(Readable.from(result.body, { objectMode: false }));
}

export function relayRoutes(deps: RelayRoutesDeps): FastifyPluginAsync {
  return (app) => {
    app.setNotFoundHandler((_request, reply) => plainError(reply, 404, 'not_found', 'No such route.'));
    app.setErrorHandler((error, _request, reply) => {
      // A body the parser refused (not JSON, too large) is the caller's: its own status, never the parser's message.
      const status = clientStatus(error);
      return status === 500
        ? reply.code(500).header('cache-control', 'no-store').send({ error: { type: 'unknown', code: 'relay_failed', message: 'The relay failed.', retryable: false } })
        : plainError(reply, status, 'bad_body', 'The request body could not be read.');
    });

    app.post('/chat/completions', { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      const result = await deps.relay.complete(bearer(request.headers.authorization), request.body);
      return respond(reply, result);
    });

    app.get('/models', async (request, reply) => respond(reply, await deps.relay.models(bearer(request.headers.authorization))));

    for (const path of ['/chat/completions', '/models']) {
      app.route({
        method: ['PUT', 'PATCH', 'DELETE', ...(path === '/models' ? ['POST'] : ['GET'])],
        url: path,
        handler: (_request, reply) =>
          plainError(reply, 405, 'method_not_allowed', 'Method not allowed.').header('allow', path === '/models' ? 'GET' : 'POST'),
      });
    }
    return Promise.resolve();
  };
}
