// Item 11 (spec 13.5, 14): the admin changes the plan of a store's owner from the store's page: a plan from the
// list, a written reason, in effect at once, and one audit line that says who, from what, to what, and why.
// A downgrade under what the account already uses is ALLOWED, and says what is now over (spec 14, PLN-1:
// a limit refuses the next add, nothing is ever deleted): the answer lists the limits that are exceeded.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminRig, merchantStore, signInAdmin, type AdminRig, type SignedIn } from './kit.ts';
import { makeStore } from '../stores/kit.ts';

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

describe('reading the plan of a store', () => {
  it('gives the current plan, every plan to choose from, and what the account uses', async () => {
    const made = await merchantStore(rig, true);
    const view = await rig.admin.storePlan(principal(), made.store.id);
    expect(view.current.code).toBe('starter');
    expect(view.plans.map((p) => p.code)).toEqual(['starter', 'growth', 'scale']);
    expect(view.usage).toMatchObject({ products: 0, staff: 0, stores: 1 });
    expect(view.over).toEqual([]);
  });

  it('says not found for a store that is not there', async () => {
    await expect(rig.admin.storePlan(principal(), '11111111-1111-4111-8111-111111111111')).rejects.toMatchObject({ code: 'store.not_found' });
    await expect(rig.admin.storePlan(principal(), 'nope')).rejects.toMatchObject({ code: 'store.not_found' });
  });
});

describe('changing it', () => {
  it('moves the owner to the plan at once, follows the plan with the AI credit, and writes who, from, to and why', async () => {
    const made = await merchantStore(rig, true);
    const result = await rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'growth', reason: 'تفاوض على عقد سنوي' });
    expect(result).toEqual({ from: 'starter', to: 'growth', over: [] });
    expect((await rig.admin.storePlan(principal(), made.store.id)).current.code).toBe('growth');
    const row = await sql('SELECT plan_code, changed_by FROM account_plans WHERE account_id = $1', [made.owner.id]);
    expect(row.rows).toEqual([{ plan_code: 'growth', changed_by: admin.account.accountId }]);
    const credit = await sql("SELECT limit_micro_usd::text AS micro FROM usage_limits WHERE kind = 'account_monthly' AND account_id = $1", [made.owner.id]);
    expect(credit.rows).toEqual([{ micro: '20000000' }]);
    const log = await rig.admin.auditLog(principal(), { storeId: made.store.id, action: 'plan.changed' });
    expect(log.items).toHaveLength(1);
    expect(log.items[0]).toMatchObject({ actorKind: 'platform_admin', actorId: admin.account.accountId, action: 'plan.changed', details: { from: 'starter', to: 'growth', reason: 'تفاوض على عقد سنوي' } });
  });

  it('wants a written reason, a plan that exists, and a plan that is a change; nothing moves when it refuses', async () => {
    const made = await merchantStore(rig, true);
    for (const reason of ['', '   ', 'ab']) {
      await expect(rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'growth', reason })).rejects.toMatchObject({ code: 'admin.plan_reason_required' });
    }
    await expect(rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'platinum', reason: 'سبب واضح' })).rejects.toMatchObject({ code: 'plan.unknown' });
    await expect(rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'starter', reason: 'سبب واضح' })).rejects.toMatchObject({ code: 'admin.plan_unchanged' });
    expect((await rig.admin.storePlan(principal(), made.store.id)).current.code).toBe('starter');
    expect((await rig.admin.auditLog(principal(), { storeId: made.store.id, action: 'plan.changed' })).items).toEqual([]);
  });

  it('allows a downgrade under the account\'s use, deletes nothing, and says which limit is now exceeded', async () => {
    const made = await merchantStore(rig, true);
    await makeStore(rig.stores, made.owner);
    await rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'growth', reason: 'ترقية مؤقتة' });
    await sql("UPDATE plans SET max_stores = 1 WHERE code = 'starter'");
    try {
      const result = await rig.admin.changeStorePlan(principal(), made.store.id, { plan: 'starter', reason: 'انتهى العقد' });
      expect(result).toEqual({ from: 'growth', to: 'starter', over: ['stores'] });
      expect((await rig.admin.storePlan(principal(), made.store.id)).over).toEqual(['stores']);
      const kept = await sql("SELECT count(*)::int AS n FROM stores WHERE owner_account_id = $1 AND status <> 'deleted'", [made.owner.id]);
      expect(kept.rows[0]).toEqual({ n: 2 });
      const log = await rig.admin.auditLog(principal(), { storeId: made.store.id, action: 'plan.changed' });
      expect(log.items[0]?.details).toMatchObject({ from: 'growth', to: 'starter', over: 'stores' });
    } finally {
      await sql("UPDATE plans SET max_stores = 3 WHERE code = 'starter'");
    }
  });

  it('refuses every door to a merchant, to nobody, and to an admin who was demoted', async () => {
    const made = await merchantStore(rig, true);
    for (const who of [made.owner, undefined]) {
      await expect(rig.admin.storePlan(who, made.store.id)).rejects.toBeDefined();
      await expect(rig.admin.changeStorePlan(who, made.store.id, { plan: 'growth', reason: 'سبب واضح' })).rejects.toBeDefined();
    }
    const gone = await signInAdmin(rig);
    await sql('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [gone.account.accountId]);
    await expect(rig.admin.changeStorePlan(gone.account.principal, made.store.id, { plan: 'growth', reason: 'سبب واضح' })).rejects.toBeDefined();
    expect((await rig.admin.storePlan(principal(), made.store.id)).current.code).toBe('starter');
  });
});
