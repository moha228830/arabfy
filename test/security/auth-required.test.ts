// SEC-3: every route not declared public refuses a request without a session,
// and its handler never runs. Generated from the registry (spec 17).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RouteMethod } from '../../src/kernel/http/routes.ts';
import { STORE_A, createFixture, materialize, type Fixture } from '../support/http-fixture.ts';

let fx: Fixture;

const protectedRoutes = (fixture: Fixture) => fixture.routes().filter((r) => r.access.kind !== 'public');

beforeAll(async () => {
  fx = await createFixture();
});

afterAll(async () => {
  await fx.server.close();
});

// The route's own method: asking a PUT as a POST would only meet "no such route".
function request(method: RouteMethod, url: string, headers: Record<string, string>) {
  return fx.server.app.inject({
    method,
    url,
    headers,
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
      const response = await request(route.method, materialize(route, STORE_A), {});
      expect(response.statusCode, route.key).toBe(401);
      // /v1 answers { code, message }; /api answers nobel's { error }.
      expect(response.json(), route.key).toMatchObject(route.surface === 'v1' ? { code: 'auth.required' } : { error: expect.any(String) });
    }
    expect(fx.hits).toEqual([]);
  });

  it('answers 401 for a token nobody issued, or one that is not a bearer', async () => {
    for (const route of protectedRoutes(fx)) {
      for (const authorization of ['Bearer tok_never_issued', 'Basic dXNlcjpwYXNz', 'Bearer', 'tok_never_issued']) {
        const response = await request(route.method, materialize(route, STORE_A), { authorization });
        expect(response.statusCode, `${route.key} ${authorization}`).toBe(401);
      }
    }
    expect(fx.hits).toEqual([]);
  });

  it('is not opened by a cookie, whatever its name (a cookie is no substitute for the header)', async () => {
    const token = fx.login({ kind: 'account', id: '44444444-4444-4444-8444-444444444444' });
    for (const route of protectedRoutes(fx)) {
      const response = await request(route.method, materialize(route, STORE_A), {
        cookie: `__Host-session=${token}; session=${token}; token=${token}`,
      });
      expect(response.statusCode, route.key).toBe(401);
    }
    expect(fx.hits).toEqual([]);
  });

  it('is open to public routes without one', async () => {
    for (const route of fx.routes().filter((r) => r.access.kind === 'public')) {
      // Open means the request reaches the handler: an empty body may be refused as invalid (400), never as unsigned (401).
      const status = (await request(route.method, materialize(route, STORE_A), {})).statusCode;
      expect([200, 201, 204, 400], `${route.key}: ${String(status)}`).toContain(status);
    }
  });
});
