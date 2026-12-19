// SEC-2, the cookie half: the admin host's session is a `__Host-` cookie, and a
// request that changes data needs the session's CSRF token in a header AND an
// Origin that is the admin host's own. /v1 routes with a bearer never take a
// cookie in its place (spec 8, 17).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import { createAdminSessionGuard, adminSessionCookies, type AdminSession, type AdminSessionStore } from '../../src/kernel/http/admin-session.ts';
import { parseSetCookie } from '../../src/kernel/http/cookies.ts';
import type { UrlConfig } from '../../src/kernel/http/urls.ts';
import { ADMIN, createFixture, type Fixture } from '../support/http-fixture.ts';

const URLS: UrlConfig = { scheme: 'https', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost' };
const ADMIN_HOST = 'admin.arabfy.localhost';
const ADMIN_ORIGIN = 'https://admin.arabfy.localhost';

class FakeAdminSessions implements AdminSessionStore {
  private readonly sessions = new Map<string, AdminSession>();

  open(principal: Principal): { token: string; csrf: string } {
    const token = `s_${randomUUID()}`;
    const csrf = `c_${randomUUID()}`;
    this.sessions.set(token, { principal, csrfToken: csrf });
    return { token, csrf };
  }

  find(token: string): Promise<AdminSession | undefined> {
    return Promise.resolve(this.sessions.get(token));
  }
}

let fx: Fixture;
const sessions = new FakeAdminSessions();

beforeAll(async () => {
  fx = await createFixture({
    server: { adminSessions: createAdminSessionGuard({ sessions, hosts: URLS, urls: URLS }) },
    extra: [
      (routes) => {
        routes.get('/v1/admin/overview', { kind: 'platform_admin', credential: 'admin_cookie' }, ({ principal }) => ({ id: principal.id }));
        routes.post('/v1/admin/stores/:storeId/suspend', { kind: 'platform_admin', credential: 'admin_cookie' }, () => ({ suspended: true }));
      },
    ],
  });
});

afterAll(async () => {
  await fx.server.close();
});

function adminRequest(options: { method: 'GET' | 'POST'; token?: string; csrf?: string; origin?: string; host?: string; url?: string }) {
  return fx.server.app.inject({
    method: options.method,
    url: options.url ?? (options.method === 'GET' ? '/v1/admin/overview' : `/v1/admin/stores/${randomUUID()}/suspend`),
    headers: {
      host: options.host ?? ADMIN_HOST,
      ...(options.token === undefined ? {} : { cookie: `__Host-session=${options.token}` }),
      ...(options.csrf === undefined ? {} : { 'x-csrf-token': options.csrf }),
      ...(options.origin === undefined ? {} : { origin: options.origin }),
    },
    ...(options.method === 'POST' ? { payload: {} } : {}),
  });
}

describe('the admin cookie session', () => {
  it('opens a read with the cookie alone', async () => {
    const { token } = sessions.open(ADMIN);
    const response = await adminRequest({ method: 'GET', token });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ id: ADMIN.id });
  });

  it('refuses a request with no cookie, or a cookie nobody issued, as 401', async () => {
    expect((await adminRequest({ method: 'GET' })).statusCode).toBe(401);
    expect((await adminRequest({ method: 'GET', token: 'forged' })).statusCode).toBe(401);
  });

  it('refuses a session that is not a platform admin as 403', async () => {
    const { token } = sessions.open({ kind: 'account', id: randomUUID() });
    expect((await adminRequest({ method: 'GET', token })).statusCode).toBe(403);
  });

  it('refuses a change without the CSRF token, and runs nothing', async () => {
    const { token } = sessions.open(ADMIN);
    const response = await adminRequest({ method: 'POST', token, origin: ADMIN_ORIGIN });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf.token' });
  });

  it('refuses a change with another session\'s token, or one that is only almost right', async () => {
    const mine = sessions.open(ADMIN);
    const other = sessions.open(ADMIN);
    expect((await adminRequest({ method: 'POST', token: mine.token, csrf: other.csrf, origin: ADMIN_ORIGIN })).statusCode).toBe(403);
    expect((await adminRequest({ method: 'POST', token: mine.token, csrf: `${mine.csrf}x`, origin: ADMIN_ORIGIN })).statusCode).toBe(403);
    expect((await adminRequest({ method: 'POST', token: mine.token, csrf: mine.csrf.slice(0, -1), origin: ADMIN_ORIGIN })).statusCode).toBe(403);
  });

  it.each([
    ['a foreign origin', 'https://evil.example'],
    ['a store origin', 'https://shop.stores.localhost'],
    ['the platform origin', 'https://arabfy.localhost'],
    ['an origin that only starts like the admin one', `${ADMIN_ORIGIN}.evil.example`],
    ['the null origin', 'null'],
    ['http instead of https', 'http://admin.arabfy.localhost'],
  ])('refuses a change from %s, even with the right CSRF token', async (_name, origin) => {
    const { token, csrf } = sessions.open(ADMIN);
    const response = await adminRequest({ method: 'POST', token, csrf, origin });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf.origin' });
  });

  it('refuses a change that sends no Origin at all', async () => {
    const { token, csrf } = sessions.open(ADMIN);
    const response = await adminRequest({ method: 'POST', token, csrf });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf.origin' });
  });

  it('accepts a change with the right token and the admin origin', async () => {
    const { token, csrf } = sessions.open(ADMIN);
    const response = await adminRequest({ method: 'POST', token, csrf, origin: ADMIN_ORIGIN });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ suspended: true });
  });

  it('serves the cookie only on the admin host: any other host answers as if the route were not there', async () => {
    const { token, csrf } = sessions.open(ADMIN);
    for (const host of ['arabfy.localhost', 'shop.stores.localhost', 'checkout.stores.localhost', 'evil.example']) {
      expect((await adminRequest({ method: 'GET', token, host })).statusCode, host).toBe(404);
      expect((await adminRequest({ method: 'POST', token, csrf, origin: ADMIN_ORIGIN, host })).statusCode, host).toBe(404);
    }
  });

  it('is no way into a /v1 route that takes a bearer: the cookie is ignored there', async () => {
    const { token, csrf } = sessions.open(ADMIN);
    const response = await fx.server.app.inject({
      method: 'GET',
      url: '/v1/admin/stats',
      headers: { host: ADMIN_HOST, cookie: `__Host-session=${token}`, 'x-csrf-token': csrf, origin: ADMIN_ORIGIN },
    });
    expect(response.statusCode).toBe(401);
  });

  it('is not opened by a bearer token on a cookie route', async () => {
    const bearer = fx.login(ADMIN);
    const response = await fx.server.app.inject({ method: 'GET', url: '/v1/admin/overview', headers: { host: ADMIN_HOST, authorization: `Bearer ${bearer}` } });
    expect(response.statusCode).toBe(401);
  });
});

describe('the cookies the admin session sets', () => {
  it('are __Host-, Secure, Path=/, without Domain, with HttpOnly and Strict on the session', () => {
    const { session, csrf } = adminSessionCookies('tok123', 'csrf456', 3600);
    const parsedSession = parseSetCookie(session.value);
    expect(parsedSession.name).toBe('__Host-session');
    expect(parsedSession.attributes.has('httponly')).toBe(true);
    expect(parsedSession.attributes.get('samesite')).toBe('Strict');
    const parsedCsrf = parseSetCookie(csrf.value);
    expect(parsedCsrf.name).toBe('__Host-csrf');
    expect(parsedCsrf.attributes.get('samesite')).toBe('Strict');
    for (const parsed of [parsedSession, parsedCsrf]) {
      expect(parsed.attributes.has('secure')).toBe(true);
      expect(parsed.attributes.get('path')).toBe('/');
      expect(parsed.attributes.has('domain')).toBe(false);
    }
  });
});
