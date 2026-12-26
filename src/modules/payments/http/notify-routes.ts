// The provider's server tells us what happened to a payment (spec 18.3). The route is public: a signature is its only
// credential, and it is the provider's to check. The signature covers the BYTES as they were sent, so the body is kept
// raw as it streams in (a pass-through that copies it aside; the route's own body limit ends an oversized one), and the
// provider reads those bytes, never a re-encoding.
import { Transform } from 'node:stream';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../../kernel/errors.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { PaymentsService } from '../application/service.ts';

export const NOTIFY_PATH = '/v1/payments/:storeId/:method/notify';
const PARAMS = z.object({ storeId: z.string().max(64), method: z.string().max(32) });
const MAX_BODY_BYTES = 64 * 1024;

// disposable-cache: holds a request's bytes only while that request is alive (the key is the request, so the entry goes with it)
const raw = new WeakMap<FastifyRequest, Buffer>();

/** Call once on the application server, before it is ready: keeps the raw body of a notification beside the parsed one. */
export function installNotificationBody(app: FastifyInstance): void {
  app.addHook('preParsing', (request, _reply, payload, done) => {
    if (request.routeOptions.url !== NOTIFY_PATH) {
      done(null, payload);
      return;
    }
    const chunks: Buffer[] = [];
    const copy = new Transform({
      transform(chunk: Buffer, _encoding, next) {
        chunks.push(chunk);
        next(null, chunk);
      },
      flush(next) {
        raw.set(request, Buffer.concat(chunks));
        next();
      },
    });
    done(null, payload.pipe(copy));
  });
}

function headersOf(request: FastifyRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string') headers[name.toLowerCase()] = value;
    else if (Array.isArray(value)) headers[name.toLowerCase()] = value.join(', ');
  }
  return headers;
}

function queryOf(request: FastifyRequest): Record<string, string> {
  const query: Record<string, string> = {};
  if (typeof request.query === 'object' && request.query !== null) {
    for (const [name, value] of Object.entries(request.query)) if (typeof value === 'string') query[name] = value;
  }
  return query;
}

export interface PaymentsApi {
  readonly payments: Pick<PaymentsService, 'receiveNotification'>;
}

export function paymentsRoutes(api: PaymentsApi): RoutePlugin {
  return (routes) => {
    routes.post(
      NOTIFY_PATH,
      { kind: 'public' },
      async ({ request, reply }) => {
        const parsed = PARAMS.safeParse(request.params);
        // A path too long to name any store or method names none: the same answer as a method with no provider.
        if (!parsed.success) throw new AppError('not_found', 'payments.method_unavailable');
        const params = parsed.data;
        // A path that names no store is answered like a store that has no such hold: nothing happened.
        await api.payments.receiveNotification({ storeId: params.storeId, method: params.method, body: raw.get(request) ?? Buffer.alloc(0), headers: headersOf(request), query: queryOf(request) });
        return reply.code(200).send({ received: true });
      },
      { bodyLimit: MAX_BODY_BYTES },
    );
  };
}
