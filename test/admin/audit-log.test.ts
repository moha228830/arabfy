// Item 13, the read side: a row carries the store's name (so the sentence can name it and link to it), the
// actor's email when the actor is platform staff (never a merchant's), and can be filtered by store (id or a
// part of its name) and by action. The lines the HTTP edge writes for admin moves that a domain line already
// tells (approve, suspend, reinstate, enter, leave) are not repeated in the list.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminRig, merchantStore, signInAdmin, type AdminRig, type SignedIn } from './kit.ts';

let rig: AdminRig;
let admin: SignedIn;
const principal = () => admin.account.principal;
const sql = (text: string, values: unknown[] = []) => rig.stores.td.admin.query(text, values);

beforeAll(async () => {
  rig = await createAdminRig();
  admin = await signInAdmin(rig);
});
afterAll(async () => {
  await rig.stores.td.drop();
});

describe('the audit rows', () => {
  it('carry the store\'s name, and the staff actor\'s email but not a merchant\'s', async () => {
    const made = await merchantStore(rig);
    await rig.admin.approveStore(principal(), made.store.id);
    const log = await rig.admin.auditLog(principal(), { storeId: made.store.id, limit: 100 });
    const approved = log.items.find((r) => r.action === 'store.approved');
    expect(approved).toMatchObject({ storeName: made.store.name, actorEmail: admin.account.email });
    const created = log.items.find((r) => r.action === 'store.created');
    expect(created?.storeName).toBe(made.store.name);
    expect(created?.actorEmail).toBeUndefined();
  });

  it('filter by store, by a part of its name or subdomain, and by action', async () => {
    const one = await merchantStore(rig);
    const two = await merchantStore(rig);
    await sql("UPDATE stores SET name = 'متجر الورد الفريد' WHERE id = $1", [two.store.id]);
    await rig.admin.approveStore(principal(), one.store.id);
    const byId = await rig.admin.auditLog(principal(), { storeId: one.store.id, limit: 100 });
    expect(byId.items.every((r) => r.storeId === one.store.id)).toBe(true);
    const byName = await rig.admin.auditLog(principal(), { store: 'الورد الفريد', limit: 100 });
    expect(byName.items.length).toBeGreaterThan(0);
    expect(byName.items.every((r) => r.storeId === two.store.id)).toBe(true);
    const bySub = await rig.admin.auditLog(principal(), { store: one.store.subdomain, limit: 100 });
    expect(bySub.items.every((r) => r.storeId === one.store.id)).toBe(true);
    const byAction = await rig.admin.auditLog(principal(), { action: 'store.approved', limit: 100 });
    expect(byAction.items.length).toBeGreaterThan(0);
    expect(byAction.items.every((r) => r.action === 'store.approved')).toBe(true);
    await expect(rig.admin.auditLog(principal(), { store: 'x'.repeat(200) })).resolves.toBeDefined();
  });

  it('do not repeat an admin move twice: the edge\'s line for it is left out when it succeeded', async () => {
    const made = await merchantStore(rig);
    await rig.stores.td.admin.query("INSERT INTO account_audit_log (id, actor_kind, actor_id, action, outcome, status, request_id, created_at) VALUES (gen_random_uuid(), 'platform_admin', $1, 'POST /v1/admin/stores/:storeId/approve', 'ok', 200, 'r1', now()), (gen_random_uuid(), 'platform_admin', $1, 'POST /v1/admin/stores/:storeId/approve', 'denied', 403, 'r2', now()), (gen_random_uuid(), 'platform_admin', $1, 'PUT /v1/admin/cap', 'ok', 204, 'r3', now())", [admin.account.accountId]);
    await rig.admin.approveStore(principal(), made.store.id);
    const all = await rig.admin.auditLog(principal(), { actorKind: 'platform_admin', limit: 100 });
    const edge = all.items.filter((r) => r.source === 'platform').map((r) => `${r.action}:${r.outcome}`);
    expect(edge).toContain('PUT /v1/admin/cap:ok');
    expect(edge).toContain('POST /v1/admin/stores/:storeId/approve:denied');
    expect(edge).not.toContain('POST /v1/admin/stores/:storeId/approve:ok');
  });
});
