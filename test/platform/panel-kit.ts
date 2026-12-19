// A server built the way main.ts builds it for the panel: the real identity and
// stores modules on Postgres, the Postgres audit, and the module route plugins,
// asked over HTTP. The fixed clock moves time; the fake mail keeps the codes the
// real sender would only deliver.
import type { InjectOptions } from 'fastify';
import type { AuditLog } from '../../src/kernel/http/audit.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { createStoresService, type StoresService } from '../../src/modules/stores/index.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createPostgresStores } from '../../src/modules/stores/infra/postgres-stores.ts';
import { createHarness, freshIp, openSignups, registerAccount, type Harness, type Registered } from '../identity/kit.ts';

export interface Panel {
  readonly h: Harness;
  readonly stores: StoresService;
  readonly server: HttpServer;
  /** A request as one signed-in account (or none), from a chosen address. */
  call(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: object, remoteAddress?: string): Promise<Reply>;
  /** A new account, signed in. */
  signUp(): Promise<Registered>;
  close(): Promise<void>;
}

export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, unknown>>;
}

export async function createPanel(): Promise<Panel> {
  const h = await createHarness();
  await openSignups(h);
  const stores = createStoresService({
    repository: createPostgresStores(h.td.db, h.clock),
    clock: h.clock,
    accountEmail: { emailConfirmed: (id) => h.identity.isEmailConfirmed(id) },
  });
  // A line is written after the answer is sent (onResponse); the test waits for the ones in flight before it looks.
  const writing = new Set<Promise<void>>();
  const real = createPostgresAudit({ db: h.td.db, clock: h.clock });
  const audit: AuditLog = {
    append(entry) {
      const pending = real.append(entry);
      const tracked = pending.then(
        () => undefined,
        () => undefined,
      );
      writing.add(tracked);
      void tracked.then(() => writing.delete(tracked));
      return pending;
    },
  };
  const server = createHttpServer({
    authenticator: h.identity.authenticator,
    storeActors: stores,
    audit,
    messages: createMessageCatalog(KERNEL_MESSAGES),
  });
  await server.register(identityRoutes({ identity: h.identity }));
  await server.register(storeRoutes({ stores }));
  await server.ready();

  return {
    h,
    stores,
    server,
    async call(token, method, url, body, remoteAddress) {
      const options: InjectOptions = {
        method,
        url,
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { payload: body }),
        ...(remoteAddress === undefined ? {} : { remoteAddress }),
      };
      const response = await server.app.inject(options);
      await new Promise((resolve) => setImmediate(resolve));
      await Promise.all(writing);
      const text = response.body;
      return { status: response.statusCode, body: text === '' ? undefined : (JSON.parse(text) as unknown), headers: response.headers };
    },
    signUp: () => registerAccount(h, { ip: freshIp() }),
    async close() {
      await server.close();
      await h.td.drop();
    },
  };
}
