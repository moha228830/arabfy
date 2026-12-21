// PLN: the plan page shows this month's AI credit used and left (from the cost ledger, the owner's account across
// every store, a pending row at its estimate), and the owner can ask for a better plan once while a request is
// open; the request lands in the platform's queue where the admin console lists it.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { createPlansService, type PlansService } from '../../src/modules/plans/index.ts';
import { createPostgresPlans } from '../../src/modules/plans/infra/postgres-plans.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from '../catalog/kit.ts';
import { makeStore } from './kit.ts';

let rig: CatalogRig;
let plans: PlansService;

beforeAll(async () => {
  rig = await createCatalogRig();
  plans = createPlansService({ repository: createPostgresPlans(rig.stores.td.db), clock: rig.stores.clock });
});
afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(run: Promise<unknown>): Promise<{ kind: string; code: string }> {
  try {
    await run;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
  throw new Error('expected a refusal');
}

async function spend(shop: { readonly storeId: string }, account: string, input: { cost?: number; estimate?: number; at: string }): Promise<void> {
  const settled = input.cost !== undefined;
  await rig.stores.td.admin.query(
    `INSERT INTO usage_entries (store_id, id, job_id, account_id, kind, status, estimate_micro_usd, cost_micro_usd, created_at, settled_at)
     VALUES ($1, $2, $3, $4, 'model', $5, $6, $7, $8, $9)`,
    [shop.storeId, randomUUID(), randomUUID(), account, settled ? 'settled' : 'pending', input.estimate ?? input.cost ?? 0, input.cost ?? null, input.at, settled ? input.at : null],
  );
}

describe('the AI credit of the month', () => {
  it('adds this month of the owner’s account across stores, a pending row at its estimate, and leaves other months and accounts out', async () => {
    const shop = await makeShop(rig);
    const second = { storeId: (await makeStore(rig.stores, { kind: 'account', id: shop.owner.id })).store.id };
    await spend(shop, shop.owner.id, { cost: 1_500_000, at: '2027-01-03T10:00:00Z' });
    await spend(shop, shop.owner.id, { estimate: 250_000, at: '2027-01-09T10:00:00Z' });
    await spend(second, shop.owner.id, { cost: 100_000, at: '2027-01-05T10:00:00Z' });
    await spend(shop, shop.owner.id, { cost: 700_000, at: '2026-12-31T23:59:59Z' });
    await spend(shop, randomUUID(), { cost: 9_000_000, at: '2027-01-04T10:00:00Z' });
    const { ai } = await plans.planOf(shop.owner);
    expect(ai.usedMicroUsd).toBe(1_850_000);
    expect(ai.limitMicroUsd).toBe(5_000_000);
    expect(ai.monthStart).toEqual(new Date('2027-01-01T00:00:00Z'));
    expect(ai.monthEnd).toEqual(new Date('2027-02-01T00:00:00Z'));
  });

  it('follows the month: a new month starts at nothing', async () => {
    const shop = await makeShop(rig);
    await spend(shop, shop.owner.id, { cost: 400_000, at: '2027-01-05T10:00:00Z' });
    expect((await plans.planOf(shop.owner)).ai.usedMicroUsd).toBe(400_000);
    rig.stores.clock.advance(30 * 24 * 60 * 60 * 1000);
    expect((await plans.planOf(shop.owner)).ai.usedMicroUsd).toBe(0);
    rig.stores.clock.advance(-30 * 24 * 60 * 60 * 1000);
  });

  it('shows the limit an admin set for the account over the plan’s', async () => {
    const shop = await makeShop(rig);
    await rig.stores.td.admin.query(`INSERT INTO usage_limits (id, kind, account_id, limit_micro_usd) VALUES ($1, 'account_monthly', $2, 3000000)`, [randomUUID(), shop.owner.id]);
    expect((await plans.planOf(shop.owner)).ai.limitMicroUsd).toBe(3_000_000);
  });
});

const owner = async (): Promise<Shop> => makeShop(rig);

describe('asking for a better plan', () => {
  it('creates one request in the platform queue, with the store and the address, and says so on the plan page', async () => {
    const shop = await owner();
    expect((await plans.planOf(shop.owner)).upgradeRequestedAt).toBeNull();
    const made = await plans.requestUpgrade(shop.owner);
    expect(made.requestedAt).toEqual(rig.stores.clock.now());
    const rows = await rig.stores.td.admin.query<{ kind: string; status: string; name: string; need: string; phone: string | null; account_id: string }>(
      `SELECT kind, status, name, need, phone, account_id FROM service_requests WHERE account_id = $1`,
      [shop.owner.id],
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({ kind: 'plan-upgrade', status: 'pending', name: 'Test shop', phone: null });
    expect(rows.rows[0]?.need).toContain(`${shop.owner.id}@seed.test`);
    expect(rows.rows[0]?.need).toContain('starter');
    expect((await plans.planOf(shop.owner)).upgradeRequestedAt).toEqual(rig.stores.clock.now());
  });

  it('is once per open request, even when two clicks arrive together, and again after the admin closes it', async () => {
    const shop = await owner();
    const results = await Promise.allSettled([plans.requestUpgrade(shop.owner), plans.requestUpgrade(shop.owner)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await refusal(plans.requestUpgrade(shop.owner))).toEqual({ kind: 'conflict', code: 'plan.upgrade_pending' });
    await rig.stores.td.admin.query(`UPDATE service_requests SET status = 'replied' WHERE account_id = $1`, [shop.owner.id]);
    expect(await refusal(plans.requestUpgrade(shop.owner))).toEqual({ kind: 'conflict', code: 'plan.upgrade_pending' });
    await rig.stores.td.admin.query(`UPDATE service_requests SET status = 'closed' WHERE account_id = $1`, [shop.owner.id]);
    expect((await plans.planOf(shop.owner)).upgradeRequestedAt).toBeNull();
    expect((await plans.requestUpgrade(shop.owner)).requestedAt).toBeInstanceOf(Date);
  });

  it('is the owner’s alone: staff with every group and an AI job are refused, and nobody signed in', async () => {
    const shop = await owner();
    const staff: Actor = { kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: scopesOfGroups(['catalog', 'orders', 'content', 'theme', 'settings']) };
    expect(await refusal(plans.requestUpgrade(staff))).toEqual({ kind: 'forbidden', code: 'plan.owner_only' });
    expect(await refusal(plans.requestUpgrade({ ...staff, kind: 'ai_job' }))).toEqual({ kind: 'forbidden', code: 'plan.owner_only' });
    expect(await refusal(plans.requestUpgrade(undefined))).toEqual({ kind: 'unauthenticated', code: 'actor.missing' });
    const none = await rig.stores.td.admin.query('SELECT 1 FROM service_requests WHERE kind = $1 AND account_id = $2', ['plan-upgrade', staff.id]);
    expect(none.rowCount).toBe(0);
  });

  it('is visible to the platform role, the admin console’s reader', async () => {
    const shop = await owner();
    await plans.requestUpgrade(shop.owner);
    const seen = await rig.stores.td.db.withPlatform(async (tx) => {
      const { sql } = await import('kysely');
      return sql<{ kind: string }>`SELECT kind FROM service_requests WHERE account_id = ${shop.owner.id}`.execute(tx);
    });
    expect(seen.rows.map((r) => r.kind)).toEqual(['plan-upgrade']);
  });
});
