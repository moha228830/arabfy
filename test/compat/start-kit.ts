// A server with the compatibility routes wired to the doubles of start-fakes.ts,
// built the way main.ts builds it: the raw-body parsers in place before any route,
// and every log line the server writes kept, so a test can read what was logged.
import { Writable } from 'node:stream';
import type { Principal } from '../../src/kernel/actor.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { compatRoutes, STREAM_TIMINGS } from '../../src/modules/compat/http/routes.ts';
import { installServiceUploadBody } from '../../src/modules/compat/http/start-routes.ts';
import { installMediaBody } from '../../src/modules/media/http/body.ts';
import { ACCOUNT_A, FakeAuthenticator, FakeStoreActors, MemoryAudit } from '../support/http-fixture.ts';
import { createFakes, NOW, URLS, type Fakes } from './fakes.ts';
import type { Reply } from './kit.ts';
import { createStartFakes, type StartFakes } from './start-fakes.ts';

export interface StartRig {
  readonly server: HttpServer;
  readonly fakes: Fakes;
  readonly start: StartFakes;
  readonly authenticator: FakeAuthenticator;
  /** Every log line the server wrote, as text. */
  readonly logs: string[];
  /** A bearer token for the default account. */
  readonly token: string;
  login(principal: Principal): string;
  request(
    method: 'GET' | 'POST',
    url: string,
    options?: { body?: object | string | Buffer; token?: string | null; headers?: Record<string, string>; ip?: string },
  ): Promise<Reply>;
  close(): Promise<void>;
}

export async function createStartRig(principal: Principal = ACCOUNT_A): Promise<StartRig> {
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(chunk.toString('utf8'));
      done();
    },
  });
  const authenticator = new FakeAuthenticator();
  const fakes = createFakes();
  const start = createStartFakes(authenticator);
  const server = createHttpServer({
    authenticator,
    storeActors: new FakeStoreActors(),
    audit: new MemoryAudit(),
    messages: createMessageCatalog(KERNEL_MESSAGES),
    // As main.ts logs requests: the path only, never the address or a query string (spec 17).
    logger: { level: 'trace', stream, serializers: { req: (request: { method: string; url: string; id: string }) => ({ method: request.method, path: request.url.split('?')[0], id: request.id }) } },
  });
  installMediaBody(server.app);
  installServiceUploadBody(server.app);
  await server.register(compatRoutes({ identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: URLS }, STREAM_TIMINGS, start.deps));
  await server.ready();
  const token = authenticator.issue(principal);
  return {
    server,
    fakes,
    start,
    authenticator,
    logs,
    token,
    login: (who) => authenticator.issue(who),
    async request(method, url, options = {}) {
      const bearer = options.token === undefined ? token : options.token;
      const response = await server.app.inject({
        method,
        url,
        headers: { ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }), ...options.headers },
        ...(options.ip === undefined ? {} : { remoteAddress: options.ip }),
        ...(options.body === undefined ? {} : { payload: options.body }),
      });
      let body: unknown;
      try {
        body = response.body === '' ? undefined : JSON.parse(response.body);
      } catch {
        body = undefined;
      }
      return { status: response.statusCode, body, headers: response.headers, text: response.body };
    },
    close: () => server.close(),
  };
}
