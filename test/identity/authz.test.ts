// IDN-2: every cell of the permission table gets a request. Allowed answers 2xx;
// denied answers 403 and is logged with who asked, where and for what. The cells
// are generated: one per store route and permission column (spec 8).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSION_COLUMNS } from '../../src/kernel/permissions.ts';
import { ACCOUNT_A, STORE_A, actorOf, createFixture, materialize, type Fixture } from '../support/http-fixture.ts';

let fx: Fixture;

beforeAll(async () => {
  fx = await createFixture();
});

afterAll(async () => {
  await fx.server.close();
});

describe('every cell of the permission table', () => {
  it('has as many cells as routes times columns', () => {
    const routes = fx.routes().filter((r) => r.access.kind === 'store');
    expect(routes.length * PERMISSION_COLUMNS.length).toBeGreaterThanOrEqual(18 * PERMISSION_COLUMNS.length);
  });

  for (const column of PERMISSION_COLUMNS) {
    describe(column.id, () => {
      it('is allowed exactly what its scopes allow, and every refusal is logged', async () => {
        const principal = { ...ACCOUNT_A, id: `${column.id}-principal`.padEnd(36, '0') };
        const actor = actorOf(column.kind, `${column.id}-actor`, STORE_A, column.scopes);
        const token = fx.join(principal, actor);
        for (const route of fx.routes().filter((r) => r.access.kind === 'store')) {
          if (route.access.kind !== 'store') continue;
          const scope = route.access.scope;
          const allowed = column.scopes.has(scope);
          const before = fx.audit.entries.length;
          const response = await fx.server.app.inject({
            method: route.method,
            url: materialize(route, STORE_A),
            headers: { authorization: `Bearer ${token}` },
            ...(route.method === 'GET' ? {} : { payload: {} }),
          });
          const cell = `${column.id} x ${route.key}`;
          if (allowed) {
            // In: the handler answered, or its own schema refused the empty body this test sends (a 400 from the handler, not the door).
            const refusedBody = response.statusCode === 400 && response.json<{ code?: string }>().code === 'request.invalid';
            expect((response.statusCode >= 200 && response.statusCode < 300) || refusedBody, `${cell}: ${String(response.statusCode)} ${response.body}`).toBe(true);
          } else {
            expect(response.statusCode, cell).toBe(403);
            expect(response.json(), cell).toMatchObject({ code: 'actor.scope_missing' });
            const logged = fx.audit.entries.slice(before).filter((e) => e.outcome === 'denied');
            expect(logged, cell).toHaveLength(1);
            expect(logged[0], cell).toMatchObject({
              actorKind: column.kind,
              actorId: actor.id,
              storeId: STORE_A,
              scope,
              action: route.key,
              status: 403,
            });
          }
        }
      });
    });
  }
});
