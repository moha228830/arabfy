// KEY-4 (spec 18.12): what no key reaches, whatever its scopes. Every store route of the application is asked with a key that
// holds every scope a key may hold, and the closed ones are the ones spec 18.12 names.
import { describe, expect, it } from 'vitest';
import { KEY_SCOPES } from '../../src/kernel/permissions.ts';
import { createFixture, materialize, STORE_A } from '../support/http-fixture.ts';
import { MODULE_ROUTE_PLUGINS } from '../support/module-routes.ts';

const TOKEN = `arf_${'a'.repeat(16)}_${'b'.repeat(43)}`;
const counter = { hit: () => undefined, used: () => 0 };

/** The areas of spec 18.12, said as route paths, and not as the code says them. */
const CLOSED = [
  /\/(?:staff|members|invites)(?:\/|$)/u,
  /\/(?:apps|payment-methods)(?:\/|$)/u,
  /\/(?:api-keys|webhooks)(?:\/|$)/u,
  /\/plan(?:\/|$)/u,
  // The store's own life (spec 18.12), not a campaign's pause and resume (spec 18.15).
  /\/stores\/:storeId\/(?:close|reopen|pause|resume|subdomain)$/u,
  /^(?:POST|PUT|PATCH|DELETE) \S+\/(?:sales\/settings|checkout-settings)$/u,
];

describe('a key with every scope it may hold', () => {
  it('is refused with 403 on every closed route, and reaches the others', async () => {
    const actor = { kind: 'api_key', id: '44444444-4444-4444-8444-444444444444', storeId: STORE_A, scopes: KEY_SCOPES } as const;
    const fx = await createFixture({ bare: true, extra: MODULE_ROUTE_PLUGINS, server: { apiKeys: { keys: { authenticate: () => Promise.resolve(actor) }, counter } } });
    const routes = fx.routes().filter((r) => r.access.kind === 'store');
    const reached: string[] = [];
    let closed = 0;
    for (const route of routes) {
      const response = await fx.server.app.inject({
        method: route.method,
        url: materialize(route, STORE_A),
        headers: { authorization: `Bearer ${TOKEN}` },
        ...(route.method === 'GET' ? {} : { payload: {} }),
      });
      const shouldBeClosed = CLOSED.some((pattern) => pattern.test(route.key));
      if (shouldBeClosed) {
        closed += 1;
        expect(response.statusCode, route.key).toBe(403);
      } else if (route.access.kind === 'store' && KEY_SCOPES.has(route.access.scope)) {
        expect(response.statusCode, route.key).not.toBe(403);
        reached.push(route.key);
      } else {
        expect(response.statusCode, route.key).toBe(403);
      }
    }
    expect(closed).toBeGreaterThan(10);
    expect(reached.length).toBeGreaterThan(50);
    // The activity log and the payment set-up are a person's and the owner's: no key reaches them (spec 18.13).
    expect(reached).not.toContain('GET /v1/stores/:storeId/activity-log');
    await fx.server.close();
  });
});
