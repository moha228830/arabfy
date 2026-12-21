// TEN-4: every registered route with a store id answers 404 when it is asked from
// another store, and its handler never runs (spec 7.2, TEN-9). The cases are
// generated from the registry, so a new route is asked without a new test.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCOPES } from '../../src/kernel/actor.ts';
import { storeRoutes, type RouteMethod } from '../../src/kernel/http/routes.ts';
import {
  ACCOUNT_A,
  ACCOUNT_B,
  STORE_A,
  STORE_B,
  actorOf,
  createFixture,
  materialize,
  type Fixture,
} from '../support/http-fixture.ts';

// describe.each needs its cases before any test runs, so the table comes from a throwaway server.
const TABLE = await (async () => {
  const probe = await createFixture();
  const routes = storeRoutes(probe.routes());
  await probe.server.close();
  return routes;
})();

let fx: Fixture;
let tokenA: string;
let tokenB: string;

beforeAll(async () => {
  fx = await createFixture();
  // A owns store A and nothing else; B owns store B and nothing else.
  tokenA = fx.join(ACCOUNT_A, actorOf('owner', ACCOUNT_A.id, STORE_A, SCOPES));
  tokenB = fx.join(ACCOUNT_B, actorOf('owner', ACCOUNT_B.id, STORE_B, SCOPES));
});

afterAll(async () => {
  await fx.server.close();
});

// The route's own method: a PUT or a DELETE asked as a POST would only meet "no such route", and prove nothing.
function ask(method: RouteMethod, url: string, token: string) {
  return fx.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(method === 'GET' ? {} : { payload: {} }),
  });
}

/** The member got in: the handler answered, or its own schema refused the empty body this test sends (a 400 from the handler, not from the door). */
function wasLetIn(response: Awaited<ReturnType<typeof ask>>): boolean {
  if (response.statusCode === 200 || response.statusCode === 201 || response.statusCode === 204) return true;
  return response.statusCode === 400 && response.json<{ code?: string }>().code === 'request.invalid';
}

describe('a route with a store id', () => {
  it('exists in the registry for the test to ask', () => {
    expect(TABLE.length).toBeGreaterThanOrEqual(SCOPES.length);
  });

  describe.each(TABLE)('$key', (route) => {
    it('answers the member of the store', async () => {
      const response = await ask(route.method, materialize(route, STORE_A), tokenA);
      expect(wasLetIn(response), `${String(response.statusCode)} ${response.body}`).toBe(true);
    });

    it("answers 404 from another store's owner, and never runs the handler", async () => {
      const before = fx.hits.length;
      const response = await ask(route.method, materialize(route, STORE_B), tokenA);
      expect(response.statusCode).toBe(404);
      expect(response.json()).toMatchObject({ code: 'store.not_found' });
      expect(fx.hits.length).toBe(before);
      // The same request from the other side.
      expect((await ask(route.method, materialize(route, STORE_A), tokenB)).statusCode).toBe(404);
    });

    it('answers a store that does not exist, or is not even an id, exactly the same', async () => {
      const foreign = await ask(route.method, materialize(route, STORE_B), tokenA);
      const unknown = await ask(route.method, materialize(route, randomUUID()), tokenA);
      const malformed = await ask(route.method, materialize(route, 'not-a-store'), tokenA);
      for (const response of [unknown, malformed]) {
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(foreign.body);
      }
    });
  });
});
