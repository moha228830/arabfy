// The panel's «اطلب ترقية الباقة» lands in service_requests as kind `plan-upgrade` (no phone, an account). The admin's
// request list shows it like any other request and says whose account asked, so the admin can find the store and change the plan.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminRig, merchantStore, signInAdmin, type AdminRig, type SignedIn } from './kit.ts';

let rig: AdminRig;
let admin: SignedIn;

beforeAll(async () => {
  rig = await createAdminRig();
  admin = await signInAdmin(rig);
});
afterAll(async () => {
  await rig.stores.td.drop();
});

describe('upgrade requests in the admin\'s list', () => {
  it('shows the kind, no phone, and the email of the account that asked', async () => {
    const made = await merchantStore(rig, true);
    const id = randomUUID();
    await rig.stores.td.admin.query(
      `INSERT INTO service_requests (id, kind, account_id, source, name, phone, need, created_at, updated_at)
       VALUES ($1, 'plan-upgrade', $2, 'panel', 'متجر الاختبار', NULL, 'أريد الانتقال إلى باقة النمو', now(), now())`,
      [id, made.owner.id],
    );
    const page = await rig.admin.serviceRequests(admin.account.principal, { status: 'pending', limit: 100 });
    const row = page.items.find((r) => r.id === id);
    expect(row).toMatchObject({ kind: 'plan-upgrade', phone: '', accountEmail: expect.stringContaining('@') });
  });

  it('leaves the email out of a request nobody signed in for', async () => {
    const id = randomUUID();
    await rig.stores.td.admin.query(
      `INSERT INTO service_requests (id, kind, source, name, phone, need, created_at, updated_at) VALUES ($1, 'quote', 'page', 'زائر', '+966500000000', 'أريد متجرًا للعطور', now(), now())`,
      [id],
    );
    const page = await rig.admin.serviceRequests(admin.account.principal, { status: 'pending', limit: 100 });
    expect(page.items.find((r) => r.id === id)?.accountEmail).toBeUndefined();
  });
});
