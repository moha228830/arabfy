// PLT-3: the permission table is generated for every actor kind, and an `app`
// actor with no scopes reaches no route. Spec 8 and 15.1.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACTOR_KINDS, OWNER_SCOPES, SCOPES, STAFF_GROUP_NAMES, STAFF_GROUPS, WRITE_ONLY_RESOURCES, isScope } from '../../src/kernel/actor.ts';
import { PERMISSION_COLUMNS } from '../../src/kernel/permissions.ts';
import { STORE_A, ACCOUNT_A, actorOf, createFixture, materialize } from '../support/http-fixture.ts';
import { MODULE_ROUTE_PLUGINS } from '../support/module-routes.ts';
import { renderPermissionDoc } from '../support/permission-doc.ts';

const DOC = fileURLToPath(new URL('../../docs/design/permissions.md', import.meta.url));

function column(id: string) {
  const found = PERMISSION_COLUMNS.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no column ${id}`);
  return found;
}

describe('the permission columns', () => {
  it('has a column for every actor kind, and one for every staff group', () => {
    expect(new Set(PERMISSION_COLUMNS.map((c) => c.kind))).toEqual(new Set(ACTOR_KINDS));
    for (const group of STAFF_GROUP_NAMES) expect(PERMISSION_COLUMNS.map((c) => c.id)).toContain(`staff:${group}`);
  });

  it('gives the owner every scope and the app none', () => {
    expect(column('owner').scopes).toEqual(OWNER_SCOPES);
    expect(column('app').scopes.size).toBe(0);
  });

  it('gives a staff group its scopes and their reads, and never the staff scopes', () => {
    for (const group of STAFF_GROUP_NAMES) {
      const scopes = column(`staff:${group}`).scopes;
      for (const scope of STAFF_GROUPS[group]) expect(scopes.has(scope)).toBe(true);
      expect(scopes.has('write_staff')).toBe(false);
      expect(scopes.has('read_staff')).toBe(false);
      for (const scope of scopes) {
        // A write-only resource (payment setup, spec 18.13) has nothing of its own to read: it is read with the settings.
        if (WRITE_ONLY_RESOURCES.some((resource) => scope === `write_${resource}`)) continue;
        const read = scope.replace('write_', 'read_');
        expect(isScope(read) && scopes.has(read), scope).toBe(true);
      }
    }
  });

  it('lets a platform admin read and never write', () => {
    const scopes = column('platform_admin').scopes;
    expect([...scopes].every((s) => s.startsWith('read_'))).toBe(true);
    expect(scopes.size).toBeGreaterThan(0);
  });

  it('keeps an AI job inside the vocabulary and away from staff, orders and settings writes', () => {
    const scopes = column('ai_job').scopes;
    for (const scope of scopes) expect(SCOPES).toContain(scope);
    for (const scope of ['write_staff', 'read_staff', 'write_orders', 'write_settings', 'write_customers'] as const) {
      expect(scopes.has(scope)).toBe(false);
    }
  });
});

describe('the app actor', () => {
  it('reaches no store route: every one answers 403', async () => {
    const fx = await createFixture();
    const token = fx.join(ACCOUNT_A, actorOf('app', 'app-installation-1', STORE_A, []));
    const routes = fx.routes().filter((r) => r.access.kind === 'store');
    expect(routes.length).toBeGreaterThanOrEqual(SCOPES.length);
    for (const route of routes) {
      const response = await fx.server.app.inject({
        method: route.method,
        url: materialize(route, STORE_A),
        headers: { authorization: `Bearer ${token}` },
        ...(route.method === 'GET' ? {} : { payload: {} }),
      });
      expect(response.statusCode, route.key).toBe(403);
    }
    expect(fx.hits).toEqual([]);
    await fx.server.close();
  });
});

describe('the generated table', () => {
  it('has a route for every scope in the vocabulary', async () => {
    const fx = await createFixture();
    const scopes = new Set(fx.routes().flatMap((r) => (r.access.kind === 'store' ? [r.access.scope] : [])));
    for (const scope of SCOPES) expect(scopes.has(scope), scope).toBe(true);
    await fx.server.close();
  });

  it('matches docs/design/permissions.md', async () => {
    // The routes of the real modules, not the fixture's one-per-scope routes: the table says what the application does.
    const fx = await createFixture({ bare: true, extra: MODULE_ROUTE_PLUGINS });
    const generated = renderPermissionDoc(fx.routes());
    await fx.server.close();
    if (process.env['UPDATE_PERMISSIONS'] === '1') await writeFile(DOC, generated);
    expect(await readFile(DOC, 'utf8')).toBe(generated);
  });
});
