// CMP-7 (spec 18.15): every merchant route of reviews, campaigns and offers asks for `read_marketing` to read and
// `write_marketing` to change, and is nothing (404) to a merchant of another store.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeEngagement } from '../../src/compose/engagement.ts';
import { createPostgresAudit } from '../../src/kernel/http/postgres-audit.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { createHttpServer, type HttpServer } from '../../src/kernel/http/server.ts';
import { IDENTITY_MESSAGES } from '../../src/modules/identity/http/messages.ts';
import { identityRoutes } from '../../src/modules/identity/http/account-routes.ts';
import { STORES_MESSAGES } from '../../src/modules/stores/http/messages.ts';
import { storeRoutes } from '../../src/modules/stores/http/store-routes.ts';
import { createHttpKit, type HttpKit, type Merchant } from '../checkout/http-kit.ts';
import { URLS } from '../checkout-pages/kit.ts';
import { createFixture } from '../support/http-fixture.ts';
import { MARKETING_ROUTE_PLUGINS } from '../support/marketing-routes.ts';
import { messagesOf, routesOf } from '../../src/compose/feature.ts';

const ID = '99999999-9999-4999-8999-999999999999';

let http: HttpKit;
let server: HttpServer;
let mine: Merchant;
let other: Merchant;

beforeAll(async () => {
  http = await createHttpKit();
  const td = http.h.td;
  const m27b = composeEngagement({
    db: td.db,
    clock: http.h.clock,
    urls: URLS,
    media: () => {
      throw new Error('no route here touches a file');
    },
    mail: { send: () => Promise.resolve() },
    payments: { startPayment: () => Promise.reject(new Error('no route here takes money')) },
    emailOf: () => Promise.resolve('owner@example.com'),
  });
  server = createHttpServer({
    authenticator: http.h.identity.authenticator,
    storeActors: http.stores,
    audit: createPostgresAudit({ db: td.db, clock: http.h.clock }),
    messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, IDENTITY_MESSAGES, STORES_MESSAGES, ...messagesOf(m27b.features))),
  });
  await server.register(identityRoutes({ identity: http.h.identity }));
  await server.register(storeRoutes({ stores: http.stores }));
  for (const plugin of routesOf(m27b.features)) await server.register(plugin);
  await server.ready();
  mine = await http.newMerchant();
  other = await http.newMerchant();
});
afterAll(async () => {
  await server.close();
  await http.close();
});

async function marketingRoutes(): Promise<{ readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE'; readonly path: string; readonly scope: string }[]> {
  const fx = await createFixture({ bare: true, extra: MARKETING_ROUTE_PLUGINS });
  const found = fx
    .routes()
    .filter((r) => r.path.includes('/marketing/'))
    .flatMap((r) => (r.access.kind === 'store' && (r.method === 'GET' || r.method === 'POST' || r.method === 'PUT' || r.method === 'DELETE') ? [{ method: r.method, path: r.path, scope: r.access.scope }] : []));
  await fx.server.close();
  return found;
}

describe('CMP-7: who may reach the marketing routes', () => {
  it('asks read_marketing to read and write_marketing to change, on every one of them', async () => {
    const routes = await marketingRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(22);
    for (const route of routes) expect(route.scope, `${route.method} ${route.path}`).toBe(route.method === 'GET' ? 'read_marketing' : 'write_marketing');
  });

  it('answers 404 to another store’s owner and 401 to nobody, on every one of them', async () => {
    for (const route of await marketingRoutes()) {
      const url = route.path.replace(':storeId', mine.storeId).replaceAll(/:\w+Id/gu, ID);
      const ask = (token: string | undefined): Promise<{ readonly statusCode: number }> =>
        server.app.inject({ method: route.method, url, headers: token === undefined ? {} : { authorization: `Bearer ${token}` }, ...(route.method === 'GET' || route.method === 'DELETE' ? {} : { payload: {} }) });
      expect((await ask(other.owner.sessionToken)).statusCode, `${route.method} ${route.path}`).toBe(404);
      expect((await ask(undefined)).statusCode, `${route.method} ${route.path}`).toBe(401);
    }
  });

  it('serves the owner of the store', async () => {
    for (const list of ['reviews', 'campaigns', 'offers']) {
      const reply = await server.app.inject({ method: 'GET', url: `/v1/stores/${mine.storeId}/marketing/${list}`, headers: { authorization: `Bearer ${mine.owner.sessionToken}` } });
      expect(reply.statusCode, list).toBe(200);
    }
  });
});
