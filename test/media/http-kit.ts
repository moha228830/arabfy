// The media routes and the media host, asked over HTTP the way main.ts wires
// them: one application server with the real use cases on a real database and a
// real folder, and the stores host's hook on a plain server.
import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type InjectOptions } from 'fastify';
import { OWNER_SCOPES, type Actor, type Principal, type Scope } from '../../src/kernel/actor.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { installMediaBody } from '../../src/modules/media/http/body.ts';
import { installMediaHost } from '../../src/modules/media/http/media-host.ts';
import { MEDIA_MESSAGES } from '../../src/modules/media/http/messages.ts';
import { mediaRoutes } from '../../src/modules/media/http/media-routes.ts';
import { FakeAuthenticator, FakeStoreActors, MemoryAudit } from '../support/http-fixture.ts';
import { createMediaRig, URLS, type MediaRig } from './kit.ts';

export interface Reply {
  readonly status: number;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: Buffer;
  json(): unknown;
}

export interface MediaHttp {
  readonly rig: MediaRig;
  readonly api: HttpServer;
  /** The stores host's server: the media host's hook in front of a page handler that says "page". */
  readonly stores: FastifyInstance;
  readonly audit: MemoryAudit;
  /** A signed-in account that holds `scopes` in a new store; its token. */
  member(subdomain: string, scopes?: Iterable<Scope>): Promise<{ readonly storeId: string; readonly token: string; readonly actor: Actor }>;
  /** A request to the application server. */
  call(method: NonNullable<InjectOptions['method']>, url: string, options?: { readonly token?: string; readonly headers?: Record<string, string>; readonly body?: Uint8Array | string }): Promise<Reply>;
  /** A request to the stores server, with a Host header. */
  host(host: string, path: string, options?: { readonly method?: InjectOptions['method']; readonly headers?: Record<string, string> }): Promise<Reply>;
  close(): Promise<void>;
}

function toReply(response: { statusCode: number; headers: Record<string, unknown>; rawPayload: Buffer }): Reply {
  return {
    status: response.statusCode,
    headers: response.headers,
    body: response.rawPayload,
    json: () => JSON.parse(response.rawPayload.toString('utf8')) as unknown,
  };
}

export interface MediaHttpOptions extends NonNullable<Parameters<typeof createMediaRig>[0]> {
  /** How the host learns a store's status; by default it reads the stores table, as main.ts does through the stores module. */
  readonly storeStatus?: (storeId: string) => Promise<string | undefined>;
}

export async function createMediaHttp(rigOptions: MediaHttpOptions = {}): Promise<MediaHttp> {
  const rig = await createMediaRig(rigOptions);
  const authenticator = new FakeAuthenticator();
  const actors = new FakeStoreActors();
  const audit = new MemoryAudit();
  const api = createHttpServer({
    authenticator,
    storeActors: actors,
    audit,
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, MEDIA_MESSAGES)),
  });
  installMediaBody(api.app);
  await api.register(mediaRoutes({ media: rig.service, urls: URLS }));
  await api.ready();

  const stores = Fastify({ logger: false });
  const storeStatus = rigOptions.storeStatus ?? (async (id: string) => (await rig.td.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [id])).rows[0]?.status);
  installMediaHost(stores, { media: rig.service, urls: URLS, storeStatus });
  stores.get('/*', (_request, reply) => reply.header('content-type', 'text/plain').send('page'));
  stores.route({ method: ['POST', 'PUT', 'DELETE'], url: '/*', handler: (_request, reply) => reply.code(405).send('page-405') });
  await stores.ready();

  return {
    rig,
    api,
    stores,
    audit,
    async member(subdomain, scopes = OWNER_SCOPES) {
      const { id, actor } = await rig.store(subdomain, scopes);
      const principal: Principal = { kind: 'account', id: randomUUID() };
      actors.grant(principal, { ...actor, id: principal.id });
      return { storeId: id, token: authenticator.issue(principal), actor };
    },
    async call(method, url, options = {}) {
      const headers: Record<string, string> = { ...options.headers };
      if (options.token !== undefined) headers['authorization'] = `Bearer ${options.token}`;
      const response = await api.app.inject({ method, url, headers, ...(options.body === undefined ? {} : { payload: Buffer.from(options.body) }) });
      return toReply(response);
    },
    async host(host, path, init = {}) {
      const response = await stores.inject({ method: init.method ?? 'GET', url: path, headers: { host, ...init.headers } });
      return toReply(response);
    },
    async close() {
      await Promise.all([api.close(), stores.close()]);
      await rig.close();
    },
  };
}
