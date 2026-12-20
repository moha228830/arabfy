// The plans the merchant sees and the platform admin changes (spec 14): every account starts on the first
// plan, the panel reads the plan and the usage, an admin moves an account, and the limits follow the plan.
// The three plans differ in commercial limits only; their numbers are the owner's (migration 0025).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { PLAN_CODES, createPlansService, type PlansService } from '../../src/modules/plans/index.ts';
import { planRoutes } from '../../src/modules/plans/http/plan-routes.ts';
import { PLANS_MESSAGES } from '../../src/modules/plans/http/messages.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import { exportRoutes } from '../../src/modules/export/http/export-routes.ts';
import { createExportService } from '../../src/modules/export/index.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { ADMIN, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createCatalogRig, makeShop, type CatalogRig } from '../catalog/kit.ts';
import { admin as adminPrincipal } from './kit.ts';

let rig: CatalogRig;
let plans: PlansService;

beforeAll(async () => {
  rig = await createCatalogRig();
  plans = createPlansService({ repository: createPostgresPlans(rig.stores.td.db), clock: rig.stores.clock });
});
afterAll(async () => {
  await rig.stores.td.drop();
});

async function code(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'no refusal';
}

describe('the plans', () => {
  it('are the three of the spec, first plan first, and the code names the same three', async () => {
    const list = await plans.listPlans(adminPrincipal());
    expect(list.map((p) => p.code)).toEqual([...PLAN_CODES]);
    for (const plan of list) {
      expect(plan.nameAr).toMatch(/[؀-ۿ]/u);
      expect(plan.nameEn).not.toBe('');
    }
    // Only the order allowance and the limits differ: nothing about speed, memory, protection or isolation is a column.
    const columns = await rig.stores.td.admin.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'plans' ORDER BY ordinal_position`);
    expect(columns.rows.map((c) => c.column_name)).toEqual(['code', 'position', 'name_ar', 'name_en', 'max_orders', 'max_stores', 'max_products', 'max_staff', 'ai_monthly_micro_usd', 'storage_bytes']);
  });
});

describe('the merchant', () => {
  it('starts on the first plan and sees what the store used', async () => {
    const shop = await makeShop(rig);
    await rig.catalog.createProduct(shop.owner, { titleEn: 'One', handle: 'one' });
    const overview = await plans.planOf(shop.owner);
    expect(overview.plan.code).toBe('starter');
    expect(overview.usage).toMatchObject({ products: 1, staff: 0, stores: 1, storageBytes: 0 });
    expect(overview.usage.orders).toMatchObject({ used: 0, allowance: overview.plan.limits.orders, overage: 0, alerted: [] });
    expect(overview.usage.orders.cycleEnd.getTime()).toBeGreaterThan(overview.usage.orders.cycleStart.getTime());
  });

  it('needs the right to read settings', async () => {
    const shop = await makeShop(rig);
    expect(await code(plans.planOf({ ...shop.owner, kind: 'staff', scopes: new Set(['read_products']) }))).toBe('actor.scope_missing');
    expect(await code(plans.planOf(undefined))).toBe('actor.missing');
  });
});

describe('the platform admin', () => {
  it('moves an account to another plan, and the limits of the new plan apply', async () => {
    await rig.stores.td.admin.query('UPDATE plans SET max_products = 1 WHERE code = $1', ['starter']);
    const shop = await makeShop(rig);
    await rig.catalog.createProduct(shop.owner, { titleEn: 'First', handle: 'first' });
    expect(await code(rig.catalog.createProduct(shop.owner, { titleEn: 'Second', handle: 'second' }))).toBe('plan.products_limit');

    const result = await plans.changePlan(adminPrincipal(), { accountId: shop.owner.id, plan: 'growth' });
    expect(result).toEqual({ accountId: shop.owner.id, plan: 'growth' });
    expect((await plans.planOf(shop.owner)).plan.code).toBe('growth');
    expect((await rig.catalog.createProduct(shop.owner, { titleEn: 'Second', handle: 'second' })).handle).toBe('second');

    // The monthly AI credit of the account follows the plan (migration 0006).
    const credit = await rig.stores.td.admin.query<{ limit_micro_usd: string }>(`SELECT limit_micro_usd FROM usage_limits WHERE kind = 'account_monthly' AND account_id = $1`, [shop.owner.id]);
    const growth = (await plans.listPlans(adminPrincipal())).find((p) => p.code === 'growth');
    expect(Number(credit.rows[0]?.limit_micro_usd)).toBe(growth?.limits.aiMonthlyMicroUsd);

    await plans.changePlan(adminPrincipal(), { accountId: shop.owner.id, plan: 'starter' });
    expect((await plans.planOf(shop.owner)).plan.code).toBe('starter');
    await rig.stores.td.admin.query('UPDATE plans SET max_products = 500 WHERE code = $1', ['starter']);
  });

  it('keeps the start of the cycles when the plan changes', async () => {
    const shop = await makeShop(rig);
    const before = (await plans.planOf(shop.owner)).usage.orders.cycleStart;
    await plans.changePlan(adminPrincipal(), { accountId: shop.owner.id, plan: 'scale' });
    expect((await plans.planOf(shop.owner)).usage.orders.cycleStart).toEqual(before);
  });

  it('is the only one who may, and a wrong plan or account is refused', async () => {
    const shop = await makeShop(rig);
    const body = { accountId: shop.owner.id, plan: 'growth' };
    expect(await code(plans.changePlan({ kind: 'account', id: shop.owner.id }, body))).toBe('plan.admin_only');
    expect(await code(plans.listPlans({ kind: 'account', id: shop.owner.id }))).toBe('plan.admin_only');
    expect(await code(plans.changePlan(undefined, body))).toBe('actor.missing');
    expect(await code(plans.changePlan(adminPrincipal(), { ...body, plan: 'platinum' }))).toBe('plan.unknown');
    expect(await code(plans.changePlan(adminPrincipal(), { accountId: 'nope', plan: 'growth' }))).toBe('plan.account_invalid');
    expect(await code(plans.changePlan(adminPrincipal(), { accountId: randomUUID(), plan: 'growth' }))).toBe('plan.account_not_found');
    expect((await plans.planOf(shop.owner)).plan.code).toBe('starter');
  });

  it('every refusal has a sentence in both languages', () => {
    for (const key of ['plan.admin_only', 'plan.unknown', 'plan.account_invalid', 'plan.account_not_found']) {
      expect(PLANS_MESSAGES.ar[key]).toMatch(/[؀-ۿ]/u);
      expect(PLANS_MESSAGES.en[key]).toBeTruthy();
    }
  });
});

describe('over HTTP', () => {
  let fx: Fixture;
  const STORE = randomUUID();

  beforeAll(async () => {
    const double = createPlansService({
      repository: {
        plans: () => plans.listPlans(adminPrincipal()),
        overviewOf: () => Promise.resolve(undefined),
        setPlan: () => Promise.resolve('ok'),
      },
    });
    const exports = createExportService({ repository: { rows: () => Promise.resolve([['=x', 'قميص']]) } });
    fx = await createFixture({
      bare: true,
      extra: [planRoutes({ plans: double }), exportRoutes({ exports })],
      server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, PLANS_MESSAGES)) },
    });
  });
  afterAll(async () => {
    await fx.server.close();
  });

  it('serves the plan to the store, the list and the change to an admin only', async () => {
    const owner = { kind: 'account', id: randomUUID() } as const;
    const token = fx.join(owner, { kind: 'owner', id: owner.id, storeId: STORE, scopes: OWNER_SCOPES });
    const app = fx.server.app;
    expect((await app.inject({ method: 'GET', url: `/v1/stores/${STORE}/plan`, headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/plans', headers: { authorization: `Bearer ${token}` } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/v1/admin/account-plan', headers: { authorization: `Bearer ${token}` }, payload: { accountId: owner.id, plan: 'growth' } })).statusCode).toBe(403);

    const adminToken = fx.login(ADMIN);
    const listed = await app.inject({ method: 'GET', url: '/v1/admin/plans', headers: { authorization: `Bearer ${adminToken}` } });
    expect(listed.statusCode).toBe(200);
    expect((listed.json<{ code: string }[]>()).map((p) => p.code)).toEqual([...PLAN_CODES]);
    const changed = await app.inject({ method: 'PUT', url: '/v1/admin/account-plan', headers: { authorization: `Bearer ${adminToken}` }, payload: { accountId: owner.id, plan: 'growth' } });
    expect(changed.statusCode).toBe(200);
    const bad = await app.inject({ method: 'PUT', url: '/v1/admin/account-plan', headers: { authorization: `Bearer ${adminToken}` }, payload: { accountId: owner.id, plan: 'growth', extra: 1 } });
    expect(bad.statusCode).toBe(400);
  });

  it('downloads the export as a UTF-8 CSV with the mark, for the store the actor belongs to', async () => {
    const owner = { kind: 'account', id: randomUUID() } as const;
    const token = fx.join(owner, { kind: 'owner', id: owner.id, storeId: STORE, scopes: OWNER_SCOPES });
    const response = await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE}/export/shoppers`, headers: { authorization: `Bearer ${token}` } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(String(response.headers['content-disposition'])).toMatch(/^attachment; filename="shoppers-[0-9-]+\.csv"$/u);
    expect(response.rawPayload.subarray(0, 3)).toEqual(Buffer.from([0xef, 0xbb, 0xbf]));
    expect(response.body).toContain("'=x,قميص");

    const staff = { kind: 'account', id: randomUUID() } as const;
    const staffToken = fx.join(staff, { kind: 'staff', id: staff.id, storeId: STORE, scopes: new Set(['read_products']) });
    expect((await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE}/export/orders`, headers: { authorization: `Bearer ${staffToken}` } })).statusCode).toBe(403);
    expect((await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE}/export/products`, headers: { authorization: `Bearer ${staffToken}` } })).statusCode).toBe(200);
  });
});
