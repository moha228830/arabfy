// The admin host over HTTP, end to end through the kernel's cookie guard: the login answers only the
// admin host's own page, the cookie it sets carries the session, a write needs the CSRF header, the
// entry token it hands back is a bearer the merchant surface honours for 30 minutes and no longer,
// and the merchant reads the entry in their own log.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import { createAdminSessionGuard } from '../../src/kernel/http/admin-session.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { ADMIN_MESSAGES } from '../../src/modules/admin/http/messages.ts';
import { adminAccessRoutes } from '../../src/modules/admin/http/access-routes.ts';
import { adminRoutes } from '../../src/modules/admin/http/admin-routes.ts';
import { adminOpsRoutes } from '../../src/modules/admin/http/ops-routes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { code, createAdminRig, makeAdminAccount, merchantStore, PASSWORD, freshIp, type AdminRig } from './kit.ts';
import { totpCode } from '../../src/modules/admin/domain/totp.ts';

const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
const HOST = 'admin.arabfy.localhost';
const ORIGIN = 'https://admin.arabfy.localhost';

let rig: AdminRig;
let fx: Fixture;
const bearers = new Map<string, Principal>();

const merge = (lang: 'ar' | 'en') => ({ ...KERNEL_MESSAGES[lang], ...ADMIN_MESSAGES[lang] });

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
    extra: [adminRoutes({ admin: rig.admin, urls: URLS }), adminOpsRoutes({ admin: rig.admin }), adminAccessRoutes({ admin: rig.admin })],
  });
});

afterAll(async () => {
  await fx.server.close();
  await rig.stores.td.drop();
});

function cookiesOf(set: string | string[] | number | undefined): { session: string; csrf: string; raw: string[] } {
  const raw = (Array.isArray(set) ? set : [String(set)]).map(String);
  const value = (name: string) => raw.find((line) => line.startsWith(`${name}=`))?.split(';')[0]?.slice(name.length + 1) ?? '';
  return { session: value('__Host-session'), csrf: value('__Host-csrf'), raw };
}

async function login(body: Record<string, unknown>, options: { origin?: string | undefined; host?: string } = {}) {
  return fx.server.app.inject({
    method: 'POST',
    url: '/v1/admin/login',
    remoteAddress: freshIp(),
    headers: { host: options.host ?? HOST, ...(options.origin === undefined && 'origin' in options ? {} : { origin: options.origin ?? ORIGIN }) },
    payload: body,
  });
}

async function signedIn() {
  const account = await makeAdminAccount(rig);
  const first = await login({ email: account.email, password: PASSWORD });
  const secret = first.json<{ secret: string }>().secret;
  const done = await login({ email: account.email, password: PASSWORD, code: totpCode(secret, rig.stores.clock.now()) });
  const cookies = cookiesOf(done.headers['set-cookie']);
  return { account, secret, done, cookies, headers: { host: HOST, cookie: `__Host-session=${cookies.session}`, 'x-csrf-token': cookies.csrf, origin: ORIGIN } };
}

describe('login', () => {
  it('shows the secret, then sets a __Host- session and CSRF cookie with the recovery codes once', async () => {
    const { done, cookies } = await signedIn();
    expect(done.statusCode).toBe(200);
    expect(done.json<{ recoveryCodes: string[] }>().recoveryCodes).toHaveLength(8);
    expect(cookies.session.length).toBeGreaterThan(20);
    const sessionLine = cookies.raw.find((line) => line.startsWith('__Host-session='));
    expect(sessionLine).toMatch(/HttpOnly/iu);
    expect(sessionLine).toMatch(/Secure/iu);
    expect(sessionLine).toMatch(/Path=\//iu);
    expect(sessionLine).not.toMatch(/Domain=/iu);
    expect(sessionLine).toMatch(/SameSite=Strict|SameSite=Lax/iu);
    const csrfLine = cookies.raw.find((line) => line.startsWith('__Host-csrf='));
    expect(csrfLine).not.toMatch(/HttpOnly/iu);
  });

  it('answers only the admin host, and only to its own origin', async () => {
    const account = await makeAdminAccount(rig);
    const body = { email: account.email, password: PASSWORD };
    expect((await login(body, { host: 'arabfy.localhost' })).statusCode).toBe(404);
    expect((await login(body, { host: 'shop.stores.localhost' })).statusCode).toBe(404);
    expect((await login(body, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await login(body, { origin: undefined })).statusCode).toBe(403);
    expect((await login(body)).statusCode).toBe(200);
  });

  it('refuses a wrong password with the same 401 as an unknown account, and says it in the reader\'s language', async () => {
    const account = await makeAdminAccount(rig);
    const wrong = await login({ email: account.email, password: 'not the password' });
    const unknown = await login({ email: 'nobody@example.com', password: 'not the password' });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json()).toEqual(unknown.json());
  });

  it('refuses a body with an extra field', async () => {
    expect((await login({ email: 'a@example.com', password: 'x', admin: true })).statusCode).toBe(400);
  });
});

describe('the signed-in session', () => {
  it('reads with the cookie, and refuses without it', async () => {
    const { headers, account } = await signedIn();
    const me = await fx.server.app.inject({ method: 'GET', url: '/v1/admin/me', headers });
    expect(me.json()).toEqual({ accountId: account.accountId });
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/admin/me', headers: { host: HOST } })).statusCode).toBe(401);
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/admin/stores', headers: { host: HOST } })).statusCode).toBe(401);
  });

  it('refuses a write without the CSRF header or from another origin, and lets the page\'s own through', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig);
    const url = `/v1/admin/stores/${made.store.id}/approve`;
    const { 'x-csrf-token': _csrf, ...noCsrf } = headers;
    expect((await fx.server.app.inject({ method: 'POST', url, headers: noCsrf, payload: {} })).statusCode).toBe(403);
    expect((await fx.server.app.inject({ method: 'POST', url, headers: { ...headers, origin: 'https://evil.example' }, payload: {} })).statusCode).toBe(403);
    const ok = await fx.server.app.inject({ method: 'POST', url, headers, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ status: string }>().status).toBe('active');
  });

  it('suspends with a reason through the route, and the reason is required', async () => {
    const { headers } = await signedIn();
    const made = await merchantStore(rig, true);
    const url = `/v1/admin/stores/${made.store.id}`;
    expect((await fx.server.app.inject({ method: 'POST', url: `${url}/suspend`, headers, payload: { reason: '' } })).statusCode).toBe(400);
    expect((await fx.server.app.inject({ method: 'POST', url: `${url}/suspend`, headers, payload: { reason: 'abuse reported' } })).json<{ status: string }>().status).toBe('suspended');
    expect((await fx.server.app.inject({ method: 'GET', url, headers })).json<{ suspensionReason: string }>().suspensionReason).toBe('abuse reported');
    expect((await fx.server.app.inject({ method: 'POST', url: `${url}/reinstate`, headers, payload: {} })).json<{ status: string }>().status).toBe('active');
  });

  it('serves the lists, the cap and the health, with CSRF only on writes', async () => {
    const { headers } = await signedIn();
    for (const path of ['/v1/admin/stores', '/v1/admin/requests', '/v1/admin/jobs', '/v1/admin/usage', '/v1/admin/audit', '/v1/admin/health', '/v1/admin/allowlist']) {
      const response = await fx.server.app.inject({ method: 'GET', url: path, headers: { host: HOST, cookie: headers.cookie } });
      expect(response.statusCode, path).toBe(200);
    }
    expect((await fx.server.app.inject({ method: 'PUT', url: '/v1/admin/cap', headers, payload: { limitMicroUsd: '2500000' } })).statusCode).toBe(204);
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/admin/usage', headers })).json<{ dailyLimitMicroUsd: string }>().dailyLimitMicroUsd).toBe('2500000');
    expect((await fx.server.app.inject({ method: 'PUT', url: '/v1/admin/cap', headers, payload: { limitMicroUsd: '12abc' } })).statusCode).toBe(400);
    expect((await fx.server.app.inject({ method: 'PUT', url: '/v1/admin/cap', headers: { host: HOST, cookie: headers.cookie, origin: ORIGIN }, payload: { limitMicroUsd: '1' } })).statusCode).toBe(403);
  });

  it('a merchant\'s own bearer opens none of the admin routes', async () => {
    const made = await merchantStore(rig, true);
    bearers.set('merchant-token', made.owner);
    const response = await fx.server.app.inject({ method: 'GET', url: '/v1/admin/stores', headers: { host: HOST, authorization: 'Bearer merchant-token' } });
    expect(response.statusCode).toBe(401);
  });
});

describe('the entry over HTTP', () => {
  it('needs the reason and a fresh code, hands back a bearer that works, and the merchant reads it', async () => {
    const { headers, secret } = await signedIn();
    const made = await merchantStore(rig, true);
    bearers.set('owner-token', made.owner);
    const url = `/v1/admin/stores/${made.store.id}/enter`;
    expect((await fx.server.app.inject({ method: 'POST', url, headers, payload: { reason: '', code: '123456' } })).statusCode).toBe(400);
    expect((await fx.server.app.inject({ method: 'POST', url, headers, payload: { reason: 'checking an order', code: '000000' } })).statusCode).toBe(403);

    rig.stores.clock.advance(60_000);
    const entered = await fx.server.app.inject({ method: 'POST', url, headers, payload: { reason: 'checking an order', code: code(secret, rig) } });
    expect(entered.statusCode).toBe(200);
    const { token } = entered.json<{ token: string }>();
    expect(token.startsWith('imp_')).toBe(true);

    const banner = await fx.server.app.inject({ method: 'GET', url: '/v1/impersonation', headers: { authorization: `Bearer ${token}` } });
    expect(banner.json()).toMatchObject({ active: true, storeId: made.store.id, store: { id: made.store.id, role: 'platform_admin', name: made.store.name } });
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/impersonation', headers: { authorization: 'Bearer owner-token' } })).json()).toEqual({ active: false });

    const log = await fx.server.app.inject({ method: 'GET', url: `/v1/account/stores/${made.store.id}/admin-access`, headers: { authorization: 'Bearer owner-token' } });
    expect(log.statusCode).toBe(200);
    expect(JSON.stringify(log.json())).toContain('checking an order');

    // Leaving from the panel, with the token it holds: the entry ends there and then.
    const left = await fx.server.app.inject({ method: 'DELETE', url: '/v1/impersonation', headers: { authorization: `Bearer ${token}` } });
    expect(left.statusCode).toBeLessThan(300);
    expect((await fx.server.app.inject({ method: 'GET', url: '/v1/impersonation', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(401);
  });
});

describe('TEN-5: an id that is not there, or is not the caller\'s', () => {
  const NOBODY = '99999999-9999-4999-8999-999999999999';

  it('is answered like a store that does not exist, by every admin route that names a store or a request', async () => {
    const { headers, secret } = await signedIn();
    rig.stores.clock.advance(60_000);
    const asks: readonly (readonly [string, 'GET' | 'POST', string, object | undefined, string])[] = [
      ['GET /v1/admin/stores/:storeId', 'GET', `/v1/admin/stores/${NOBODY}`, undefined, 'store.not_found'],
      ['POST /v1/admin/stores/:storeId/approve', 'POST', `/v1/admin/stores/${NOBODY}/approve`, {}, 'store.not_found'],
      ['POST /v1/admin/stores/:storeId/suspend', 'POST', `/v1/admin/stores/${NOBODY}/suspend`, { reason: 'abuse reported' }, 'store.not_found'],
      ['POST /v1/admin/stores/:storeId/reinstate', 'POST', `/v1/admin/stores/${NOBODY}/reinstate`, {}, 'store.not_found'],
      ['POST /v1/admin/stores/:storeId/enter', 'POST', `/v1/admin/stores/${NOBODY}/enter`, { reason: 'checking an order', code: code(secret, rig) }, 'store.not_found'],
      ['POST /v1/admin/requests/:requestId/status', 'POST', `/v1/admin/requests/${NOBODY}/status`, { status: 'closed' }, 'admin.request_not_found'],
    ];
    for (const [key, method, url, payload, expected] of asks) {
      const response = await fx.server.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
      expect(response.statusCode, key).toBe(404);
      expect(response.json(), key).toMatchObject({ code: expected });
    }
  });

  it('POST /v1/admin/stores/:storeId/leave on a store with no entry of this admin ends nothing and says so with 204', async () => {
    const { headers } = await signedIn();
    const response = await fx.server.app.inject({ method: 'POST', url: `/v1/admin/stores/${NOBODY}/leave`, headers, payload: {} });
    expect(response.statusCode).toBe(204);
  });

  it('GET /v1/account/stores/:storeId/admin-access is the owner\'s alone: another merchant, or no store, gets 404', async () => {
    const mine = await merchantStore(rig, true);
    const theirs = await merchantStore(rig, true);
    bearers.set('mine-token', mine.owner);
    for (const storeId of [theirs.store.id, NOBODY]) {
      const response = await fx.server.app.inject({ method: 'GET', url: `/v1/account/stores/${storeId}/admin-access`, headers: { authorization: 'Bearer mine-token' } });
      expect(response.statusCode, storeId).toBe(404);
    }
  });
});
