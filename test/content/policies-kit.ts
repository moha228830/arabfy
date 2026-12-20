// Shared set-up for the policy tests: the content kit's database, accounts and
// stores, plus the policies module wired the way the composition root wires it
// (real Postgres, real route plugins), asked over HTTP.
import Fastify, { type FastifyInstance } from 'fastify';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createStorePolicies, type StorePoliciesService } from '../../src/modules/policies/index.ts';
import { createPostgresPolicies } from '../../src/modules/policies/infra/postgres-policies.ts';
import { policyRoutes } from '../../src/modules/policies/http/policy-routes.ts';
import { storefrontPolicyRoutes } from '../../src/modules/policies/http/storefront-policy-routes.ts';
import { legalRoutes } from '../../src/modules/policies/http/legal-routes.ts';
import { POLICIES_MESSAGES } from '../../src/modules/policies/http/messages.ts';
import { createContentKit, URLS, type ContentKit, type Reply } from './kit.ts';

export interface PoliciesKit {
  readonly base: ContentKit;
  readonly policies: StorePoliciesService;
  readonly server: HttpServer;
  readonly storefront: FastifyInstance;
  readonly platform: FastifyInstance;
  call(token: string | undefined, method: 'GET' | 'PUT', url: string, body?: object): Promise<Reply>;
  /** A GET to the store host or the platform host. */
  get(app: FastifyInstance, host: string, path: string, headers?: Record<string, string>): Promise<{ status: number; body: string; headers: Record<string, unknown> }>;
  /** Makes the store one the storefront shows. */
  activate(storeId: string): Promise<void>;
  close(): Promise<void>;
}

export async function createPoliciesKit(): Promise<PoliciesKit> {
  const base = await createContentKit();
  const { h } = base;
  const policies = createStorePolicies({
    repository: createPostgresPolicies(h.td.db),
    stores: { resolve: (subdomain) => h.td.db.resolveStore(subdomain) },
    clock: h.clock,
  });
  const server = createHttpServer({
    authenticator: h.identity.authenticator,
    storeActors: base.stores,
    audit: createPostgresAudit({ db: h.td.db, clock: h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, POLICIES_MESSAGES)),
  });
  await server.register(identityRoutes({ identity: h.identity }));
  await server.register(storeRoutes({ stores: base.stores }));
  await server.register(policyRoutes({ policies }));
  await server.ready();

  const storefront = Fastify({ logger: false });
  await storefront.register(storefrontPolicyRoutes({ policies, urls: URLS }));
  await storefront.ready();
  const platform = Fastify({ logger: false });
  await platform.register(legalRoutes({ urls: URLS }));
  await platform.ready();

  return {
    base,
    policies,
    server,
    storefront,
    platform,
    async call(token, method, url, body) {
      const response = await server.app.inject({
        method,
        url,
        headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        ...(body === undefined ? {} : { payload: body }),
      });
      await new Promise((resolve) => setImmediate(resolve));
      return { status: response.statusCode, body: response.body === '' ? undefined : (JSON.parse(response.body) as unknown), headers: response.headers };
    },
    async get(app, host, path, headers = {}) {
      const response = await app.inject({ method: 'GET', url: path, headers: { host, ...headers } });
      return { status: response.statusCode, body: response.body, headers: response.headers };
    },
    async activate(storeId) {
      await h.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [storeId]);
    },
    async close() {
      await storefront.close();
      await platform.close();
      await server.close();
      await base.close();
    },
  };
}

export const PLATFORM_HOST = URLS.platformDomain;
