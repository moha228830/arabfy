// The apps routes (spec 18.4, APP-9). The merchant's are store routes under /v1 like every panel route: another store's id is a
// 404 before the handler runs (TEN-4), and each use case checks its scope again. Settings is the resource of spec 3:
// `read_settings` to look, `write_payments` to change. The notification entry is public: the sender's signature, which the app
// checks, is its only credential. The signature covers the BYTES as they were sent, so the body is kept raw as it streams in.
import { Transform } from 'node:stream';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../../../kernel/errors.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin } from '../../../kernel/http/routes.ts';
import type { AppsService } from '../application/service.ts';

export const INBOUND_PATH = '/v1/apps/:storeId/:appId/notify';
const MAX_BODY_BYTES = 64 * 1024;
const BASE = '/v1/stores/:storeId/apps';
const READ = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE = { kind: 'store', scope: 'write_payments', storeParam: 'storeId' } as const;

const APP = z.object({ appId: z.string().max(64) });
const INBOUND = z.object({ storeId: z.string().max(64), appId: z.string().max(64) });
const SETTINGS = z.strictObject({ fields: z.record(z.string().max(64), z.string().max(1000)) });

// disposable-cache: holds a request's bytes only while that request is alive (the key is the request, so the entry goes with it)
const raw = new WeakMap<FastifyRequest, Buffer>();

/** Call once on the application server, before it is ready: keeps the raw body of a notification beside the parsed one. */
export function installInboundBody(app: FastifyInstance): void {
  app.addHook('preParsing', (request, _reply, payload, done) => {
    if (request.routeOptions.url !== INBOUND_PATH) {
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

export interface AppsApi {
  readonly apps: Pick<AppsService, 'list' | 'get' | 'install' | 'configure' | 'enable' | 'pause' | 'resume' | 'remove' | 'receive' | 'challenge'>;
}

export function appsRoutes({ apps }: AppsApi): RoutePlugin {
  return (routes) => {
    routes.get(BASE, READ, ({ actor }) => apps.list(actor));
    routes.get(`${BASE}/:appId`, READ, ({ actor, request }) => apps.get(actor, parseInput(APP, request.params).appId));
    routes.post(`${BASE}/:appId/install`, WRITE, async ({ actor, request, reply }) => reply.code(201).send(await apps.install(actor, parseInput(APP, request.params).appId)));
    routes.put(`${BASE}/:appId/settings`, WRITE, ({ actor, request }) => apps.configure(actor, parseInput(APP, request.params).appId, parseInput(SETTINGS, request.body).fields));
    routes.post(`${BASE}/:appId/enable`, WRITE, ({ actor, request }) => apps.enable(actor, parseInput(APP, request.params).appId));
    routes.post(`${BASE}/:appId/pause`, WRITE, ({ actor, request }) => apps.pause(actor, parseInput(APP, request.params).appId));
    routes.post(`${BASE}/:appId/resume`, WRITE, ({ actor, request }) => apps.resume(actor, parseInput(APP, request.params).appId));
    routes.delete(`${BASE}/:appId`, WRITE, ({ actor, request }) => apps.remove(actor, parseInput(APP, request.params).appId));

    // The provider's check of the address (spec 18.16): public like the notification, and answered only to the right token.
    routes.get(INBOUND_PATH, { kind: 'public' }, async ({ request, reply }) => {
      const parsed = INBOUND.safeParse(request.params);
      if (!parsed.success) throw new AppError('not_found', 'apps.not_found');
      const answer = await apps.challenge(parsed.data.storeId, parsed.data.appId, queryOf(request));
      return reply.code(200).header('content-type', 'text/plain; charset=utf-8').send(answer);
    });

    routes.post(
      INBOUND_PATH,
      { kind: 'public' },
      async ({ request, reply }) => {
        const parsed = INBOUND.safeParse(request.params);
        // A path too long to name any store or app names none: the same answer as an app that is not there.
        if (!parsed.success) throw new AppError('not_found', 'apps.not_found');
        await apps.receive({ storeId: parsed.data.storeId, appId: parsed.data.appId, body: raw.get(request) ?? Buffer.alloc(0), headers: headersOf(request), query: queryOf(request) });
        // Answered now; the work is the worker's.
        return reply.code(200).send({ received: true });
      },
      { bodyLimit: MAX_BODY_BYTES },
    );
  };
}
