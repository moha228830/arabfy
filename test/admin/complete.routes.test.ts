// The routes of the finished console (items 11-13) over HTTP, through the kernel's cookie guard: the plan of a store
// (GET /v1/admin/stores/:storeId/plan, PUT /v1/admin/stores/:storeId/plan), the metrics (GET /v1/admin/metrics),
// and the audit list's new filters. A session exists only after the password and the second step; no cookie, a
// merchant's bearer, a write without the CSRF header and another origin are all refused.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import { createAdminSessionGuard } from '../../src/kernel/http/admin-session.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { ADMIN_MESSAGES } from '../../src/modules/admin/http/messages.ts';
import { adminCompleteRoutes } from '../../src/modules/admin/http/complete-routes.ts';
import { adminOpsRoutes } from '../../src/modules/admin/http/ops-routes.ts';
import { totpCode } from '../../src/modules/admin/domain/totp.ts';
import { PLANS_MESSAGES } from '../../src/modules/plans/http/messages.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { createAdminRig, makeAdminAccount, merchantStore, PASSWORD, freshIp, type AdminRig } from './kit.ts';
import { adminRoutes } from '../../src/modules/admin/http/admin-routes.ts';

const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
const HOST = 'admin.arabfy.localhost';
const ORIGIN = 'https://admin.arabfy.localhost';

let rig: AdminRig;
let fx: Fixture;
const bearers = new Map<string, Principal>();
const merge = (lang: 'ar' | 'en') => ({ ...KERNEL_MESSAGES[lang], ...ADMIN_MESSAGES[lang], ...PLANS_MESSAGES[lang] });

beforeAll(async () => {
  rig = await createAdminRig();
  fx = await createFixture({
    bare: true,
    server: {
      authenticator: rig.admin.entryAuthenticator({ authenticate: (token) => Promise.resolve(bearers.get(token)) }),
      storeActors: rig.admin.entryActors(rig.stores.strict),
      adminSessions: createAdminSessionGuard({ sessions: rig.admin.sessions, hosts: URLS, urls: URLS }),
      messages: createMessageCatalog({ ar: merge('ar'), en: merge('en') }),
    },
    extra: [adminRoutes({ admin: rig.admin, urls: URLS }), adminOpsRoutes({ admin: rig.admin }), adminCompleteRoutes({ admin: rig.admin })],
  });
});
afterAll(async () => {
  await fx.server.close();
  await rig.stores.td.drop();
});

async function signedIn() {
  const account = await makeAdminAccount(rig);
  const login = (body: Record<string, unknown>) =>
    fx.server.app.inject({ method: 'POST', url: '/v1/admin/login', remoteAddress: freshIp(), headers: { host: HOST, origin: ORIGIN }, payload: body });
  const first = await login({ email: account.email, password: PASSWORD });
  const done = await login({ email: account.email, password: PASSWORD, code: totpCode(first.json<{ secret: string }>().secret, rig.stores.clock.now()) });
  const raw = ([] as string[]).concat(done.headers['set-cookie'] ?? '');
  const value = (name: string) => raw.find((l) => l.startsWith(`${name}=`))?.split(';')[0]?.slice(name.length + 1) ?? '';
  return { headers: { host: HOST, cookie: `__Host-session=${value('__Host-session')}`, 'x-csrf-token': value('__Host-csrf'), origin: ORIGIN } };
}

describe('GET /v1/admin/stores/:storeId/plan and PUT /v1/admin/stores/:storeId/plan', () => {
  it('reads the plan, changes it with a reason, and answers what is now over', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig, true);
    const url = `/v1/admin/stores/${made.store.id}/plan`;
    const read = await fx.server.app.inject({ method: 'GET', url, headers });
    expect(read.statusCode).toBe(200);
    expect(read.json<{ current: { code: string }; plans: unknown[] }>()).toMatchObject({ current: { code: 'starter' }, plans: expect.any(Array) });
    expect((await fx.server.app.inject({ method: 'PUT', url, headers, payload: { plan: 'growth', reason: '' } })).statusCode).toBe(400);
    expect((await fx.server.app.inject({ method: 'PUT', url, headers, payload: { plan: 'growth', reason: 'عقد جديد مع التاجر', extra: 1 } })).statusCode).toBe(400);
    const done = await fx.server.app.inject({ method: 'PUT', url, headers, payload: { plan: 'growth', reason: 'عقد جديد مع التاجر' } });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({ from: 'starter', to: 'growth', over: [] });
  });

  it('says in the reader\'s language why a change with no reason is refused', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig, true);
    const response = await fx.server.app.inject({ method: 'PUT', url: `/v1/admin/stores/${made.store.id}/plan`, headers: { ...headers, 'accept-language': 'en' }, payload: { plan: 'growth', reason: 'x' } });
    expect(response.json<{ code: string; message: string }>()).toMatchObject({ code: 'admin.plan_reason_required' });
    expect(response.json<{ message: string }>().message).toMatch(/reason/iu);
  });

  it('answers a store that is not there as one that does not exist', async () => {
    const { headers } = await signedIn();
    const url = '/v1/admin/stores/11111111-1111-4111-8111-111111111111/plan';
    expect((await fx.server.app.inject({ method: 'GET', url, headers })).statusCode).toBe(404);
    expect((await fx.server.app.inject({ method: 'PUT', url, headers, payload: { plan: 'growth', reason: 'سبب واضح' } })).statusCode).toBe(404);
  });

  it('refuses no cookie, a merchant\'s bearer, a write without the CSRF header, and another origin', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig, true);
    bearers.set('merchant-token', made.owner);
    const url = `/v1/admin/stores/${made.store.id}/plan`;
    const body = { plan: 'growth', reason: 'سبب واضح' };
    expect((await fx.server.app.inject({ method: 'GET', url, headers: { host: HOST } })).statusCode).toBe(401);
    expect((await fx.server.app.inject({ method: 'PUT', url, headers: { host: HOST }, payload: body })).statusCode).toBe(401);
    expect((await fx.server.app.inject({ method: 'GET', url, headers: { host: HOST, authorization: 'Bearer merchant-token' } })).statusCode).toBeGreaterThanOrEqual(401);
    const { 'x-csrf-token': _csrf, ...noCsrf } = headers;
    expect((await fx.server.app.inject({ method: 'PUT', url, headers: noCsrf, payload: body })).statusCode).toBe(403);
    expect((await fx.server.app.inject({ method: 'PUT', url, headers: { ...headers, origin: 'https://evil.example' }, payload: body })).statusCode).toBe(403);
    expect((await fx.server.app.inject({ method: 'GET', url, headers })).json<{ current: { code: string } }>().current.code).toBe('starter');
  });
});

describe('GET /v1/admin/metrics', () => {
  it('serves the numbers to the admin session and to nobody else', async () => {
    const { headers } = await signedIn();
    const ok = await fx.server.app.inject({ method: 'GET', url: '/v1/admin/metrics', headers });
    expect(ok.statusCode).toBe(200);
    expect(Object.keys(ok.json<object>()).toSorted()).toEqual(['ai', 'buildSuccess', 'daily', 'generatedAt', 'nearAllowance', 'stores', 'totals']);
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/admin/metrics', headers: { host: HOST } })).statusCode).toBe(401);
    const made = await merchantStore(rig, true);
    bearers.set('merchant-token', made.owner);
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/admin/metrics', headers: { host: HOST, authorization: 'Bearer merchant-token' } })).statusCode).toBeGreaterThanOrEqual(401);
  });
});

describe('GET /v1/admin/audit', () => {
  it('takes a store filter and answers rows with the store\'s name', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig, true);
    const response = await fx.server.app.inject({ method: 'GET', url: `/v1/admin/audit?storeId=${made.store.id}&action=store.`, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json<{ items: { storeName: string }[] }>().items[0]?.storeName).toBe(made.store.name);
    expect((await fx.server.app.inject({ method: 'GET', url: `/v1/admin/audit?store=${encodeURIComponent(made.store.subdomain)}`, headers })).statusCode).toBe(200);
  });
});
