// SEC-3: every route not declared public refuses a request without a session,
// and its handler never runs. Generated from the registry (spec 17).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeclaredRoute } from '../../src/kernel/http/routes.ts';
import { FIXTURE_ADMIN_HOST, STORE_A, createFixture, materialize, type Fixture } from '../support/http-fixture.ts';

let fx: Fixture;

const protectedRoutes = (fixture: Fixture) => fixture.routes().filter((r) => r.access.kind !== 'public');
// Public to the session check, but opened by a credential of their own (spec 8): the live stream takes a one-use ticket.
const OWN_CREDENTIAL = new Set(['GET /api/projects/:id/events']);

beforeAll(async () => {
  fx = await createFixture();
});

afterAll(async () => {
  await fx.server.close();
});

// The route's own method: asking a PUT as a POST would only meet "no such route". A route of the admin console is asked on the
// admin host, the only one that answers it (on another host it is "no such route", which is not the question here).
function request(route: DeclaredRoute, url: string, headers: Record<string, string>) {
  const { method } = route;
  const adminRoute = route.access.kind === 'platform_admin' && route.access.credential === 'admin_cookie';
  return fx.server.app.inject({
    method,
    url,
    headers: adminRoute ? { host: FIXTURE_ADMIN_HOST, ...headers } : headers,
    ...(method === 'GET' ? {} : { payload: {} }),
  });
}

describe('a route that is not public', () => {

  it('exists for each access kind the registry knows', () => {
    const kinds = new Set(protectedRoutes(fx).map((r) => r.access.kind));
    expect(kinds).toEqual(new Set(['principal', 'store', 'platform_admin']));
  });

  it('answers 401 without a session, with no handler run', async () => {
    for (const route of protectedRoutes(fx)) {
      const response = await request(route, materialize(route, STORE_A), {});
      expect(response.statusCode, route.key).toBe(401);
      // /v1 answers { code, message }; /api answers nobel's { error }.
      expect(response.json(), route.key).toMatchObject(route.surface === 'v1' ? { code: 'auth.required' } : { error: expect.any(String) });
    }
    expect(fx.hits).toEqual([]);
  });

  it('answers 401 for a token nobody issued, or one that is not a bearer', async () => {
    for (const route of protectedRoutes(fx)) {
      for (const authorization of ['Bearer tok_never_issued', 'Basic dXNlcjpwYXNz', 'Bearer', 'tok_never_issued']) {
        const response = await request(route, materialize(route, STORE_A), { authorization });
        expect(response.statusCode, `${route.key} ${authorization}`).toBe(401);
      }
    }
    expect(fx.hits).toEqual([]);
  });

  it('is not opened by a cookie, whatever its name (a cookie is no substitute for the header)', async () => {
    const token = fx.login({ kind: 'account', id: '44444444-4444-4444-8444-444444444444' });
    for (const route of protectedRoutes(fx)) {
      const response = await request(route, materialize(route, STORE_A), {
        cookie: `__Host-session=${token}; session=${token}; token=${token}`,
      });
      expect(response.statusCode, route.key).toBe(401);
    }
    expect(fx.hits).toEqual([]);
  });

  it('is open to public routes without one', async () => {
    for (const route of fx.routes().filter((r) => r.access.kind === 'public' && !OWN_CREDENTIAL.has(r.key))) {
      // Open means the request reaches the handler: an empty body may be refused as invalid (400), an id nobody
      // made as unknown (404), or accepted for later (202); never as unsigned (401/403), and the handler never fails (5xx).
      const status = (await request(route, materialize(route, STORE_A), {})).statusCode;
      expect(status === 401 || status === 403 || status >= 500, `${route.key}: ${String(status)}`).toBe(false);
    }
  });

  it('refuses a public route that carries its own credential when that credential is missing or forged', async () => {
    const routes = fx.routes().filter((r) => OWN_CREDENTIAL.has(r.key));
    expect(routes.map((r) => r.key).toSorted()).toEqual([...OWN_CREDENTIAL].toSorted());
    for (const route of routes) {
      for (const query of ['', '?ticket=tk_never_issued']) {
        const status = (await request(route, `${materialize(route, STORE_A)}${query}`, {})).statusCode;
        expect(status, `${route.key}${query}`).toBe(401);
      }
    }
  });
});
