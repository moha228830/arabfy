// PLT-1: every route of the store panel lives under /v1, and the panel has no
// route outside it. The panel is a client of the public API like any app (spec
// 15.1). Checked from the registry, and enforced when a route is declared.
import { describe, expect, it } from 'vitest';
import { RouteRegistry } from '../../src/kernel/http/routes.ts';
import { createFixture } from '../support/http-fixture.ts';

describe('the routes of the store panel', () => {
  it('all live under /v1', async () => {
    const fx = await createFixture();
    const panel = fx.routes().filter((r) => r.access.kind === 'store' || r.access.kind === 'platform_admin');
    expect(panel.length).toBeGreaterThan(0);
    for (const route of panel) expect(route.path.startsWith('/v1/'), route.key).toBe(true);
    await fx.server.close();
  });

  it('are the only authenticated routes outside /api: nothing signed-in is served from a page path', async () => {
    const fx = await createFixture();
    for (const route of fx.routes()) {
      if (route.surface === 'page') expect(route.access.kind, route.key).toBe('public');
    }
    await fx.server.close();
  });

  it('cannot be declared anywhere else', () => {
    const registry = new RouteRegistry();
    const store = { kind: 'store', scope: 'read_products', storeParam: 'storeId' } as const;
    expect(() => registry.declare({ method: 'GET', path: '/panel/:storeId/products', access: store })).toThrow(/\/v1/);
    expect(() => registry.declare({ method: 'GET', path: '/api/stores/:storeId/products', access: store })).toThrow(/\/v1/);
    expect(() => registry.declare({ method: 'GET', path: '/admin/stats', access: { kind: 'platform_admin' } })).toThrow(/\/v1/);
    expect(() => registry.declare({ method: 'GET', path: '/v1/stores/:storeId/products', access: store })).not.toThrow();
  });
});
