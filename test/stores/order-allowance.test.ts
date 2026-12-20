// PLN-2: a store that reached its monthly order allowance keeps selling. The shopper's next order
// succeeds, the overage is recorded, and the merchant is alerted at 80% and at 100%, once per
// threshold (the database enforces it, so two orders at once cannot alert twice). The count starts
// from zero with the next cycle, which runs from the plan's start day; an order that was rejected
// or expired still counts (spec 14). The numbers are the owner's: the test sets its own allowance.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultEventSchemas } from '../../src/kernel/events/schemas.ts';
import { closeRig, createOrdersRig, makeShop, makeVariant, place, type OrdersRig } from '../orders/kit.ts';
import type { Shop } from '../catalog/kit.ts';

const ALLOWANCE = 10;
const DAY_MS = 24 * 60 * 60 * 1000;
const TYPE = 'plan.allowance_reached';
// The plan started on the 5th of a month: the cycles run from the 5th to the 5th.
const PLAN_STARTED = '2026-12-05T08:30:00.000Z';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
  await rig.admin.query('UPDATE plans SET max_orders = $1 WHERE code = $2', [ALLOWANCE, 'starter']);
});
afterAll(async () => {
  await closeRig(rig);
});

/** A shop whose account started its plan on the 5th. The clock of the rig is the 10th of January 2027. */
async function shopOnPlan(): Promise<{ shop: Shop; variantId: string }> {
  const shop = await makeShop(rig.catalog);
  await rig.admin.query(`INSERT INTO account_plans (account_id, plan_code, started_at) VALUES ($1, 'starter', $2)`, [shop.owner.id, PLAN_STARTED]);
  return { shop, variantId: await makeVariant(rig, { shop }) };
}

async function alerts(shop: Shop): Promise<{ threshold: number; used: number; allowance: number }[]> {
  const r = await rig.admin.query<{ payload: { threshold: number; used: number; allowance: number } }>(
    'SELECT payload FROM outbox_events WHERE store_id = $1 AND type = $2 ORDER BY created_at, entity_version',
    [shop.storeId, TYPE],
  );
  return r.rows.map((row) => row.payload);
}

async function cycles(shop: Shop): Promise<{ cycle: string; used: number; overage: number }[]> {
  const r = await rig.admin.query<{ cycle: string; used: number; overage: number }>(
    `SELECT to_char(cycle_start AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS cycle, orders_count AS used, overage_count AS overage
       FROM order_allowance_cycles WHERE store_id = $1 ORDER BY cycle_start`,
    [shop.storeId],
  );
  return r.rows;
}

async function placeMany(shop: Shop, variantId: string, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) await place(rig, { variantId, storeId: shop.storeId });
}

describe('an order over the allowance', () => {
  it('still succeeds, and the overage is recorded', async () => {
    const { shop, variantId } = await shopOnPlan();
    await placeMany(shop, variantId, ALLOWANCE);
    const over = await place(rig, { variantId, storeId: shop.storeId });
    const again = await place(rig, { variantId, storeId: shop.storeId });
    expect(over.status).toBe('pending_confirmation');
    expect(again.number).toBe(over.number + 1);
    expect(await cycles(shop)).toEqual([{ cycle: '2027-01-05', used: ALLOWANCE + 2, overage: 2 }]);
  });
});

describe('the merchant is alerted', () => {
  it('at 80% and at 100%, once each, with an event that carries no personal data', async () => {
    const { shop, variantId } = await shopOnPlan();
    await placeMany(shop, variantId, 7);
    expect(await alerts(shop)).toEqual([]);
    await placeMany(shop, variantId, 1);
    expect(await alerts(shop)).toEqual([expect.objectContaining({ threshold: 80, used: 8, allowance: ALLOWANCE })]);
    await placeMany(shop, variantId, 1);
    expect(await alerts(shop)).toHaveLength(1);
    await placeMany(shop, variantId, 1);
    expect((await alerts(shop)).map((a) => a.threshold)).toEqual([80, 100]);
    await placeMany(shop, variantId, 3);
    expect((await alerts(shop)).map((a) => a.threshold)).toEqual([80, 100]);

    const events = await rig.admin.query<{ payload: Record<string, unknown>; entity_type: string }>('SELECT payload, entity_type FROM outbox_events WHERE store_id = $1 AND type = $2', [shop.storeId, TYPE]);
    for (const event of events.rows) {
      defaultEventSchemas().check(TYPE, event.payload);
      expect(event.entity_type).toBe('order_allowance');
      expect(Object.keys(event.payload).toSorted()).toEqual(['allowance', 'cycleStart', 'threshold', 'used']);
    }
  });

  it('once per threshold when orders arrive together', async () => {
    const { shop, variantId } = await shopOnPlan();
    const results = await Promise.allSettled(Array.from({ length: 15 }, () => place(rig, { variantId, storeId: shop.storeId })));
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect((await alerts(shop)).map((a) => a.threshold).toSorted((x, y) => x - y)).toEqual([80, 100]);
    expect(await cycles(shop)).toEqual([{ cycle: '2027-01-05', used: 15, overage: 5 }]);
  });

  it('is enforced by the database: a second alert for the same threshold and cycle cannot be written', async () => {
    const { shop, variantId } = await shopOnPlan();
    await placeMany(shop, variantId, 8);
    const insert = `INSERT INTO order_allowance_alerts (store_id, cycle_start, threshold, raised_at) VALUES ($1, '2027-01-05T00:00:00Z', 80, now())`;
    await expect(rig.admin.query(insert, [shop.storeId])).rejects.toThrow(/order_allowance_alerts_pkey/);
  });

  it('at once at 100% when the allowance is one, and never for a plan without an allowance', async () => {
    await rig.admin.query(`UPDATE plans SET max_orders = 1 WHERE code = 'starter'`);
    const tiny = await shopOnPlan();
    await placeMany(tiny.shop, tiny.variantId, 1);
    expect((await alerts(tiny.shop)).map((a) => a.threshold)).toEqual([80, 100]);
    await rig.admin.query(`UPDATE plans SET max_orders = $1 WHERE code = 'starter'`, [ALLOWANCE]);

    const open = await makeShop(rig.catalog);
    await rig.admin.query(`INSERT INTO account_plans (account_id, plan_code, started_at) VALUES ($1, 'scale', $2)`, [open.owner.id, PLAN_STARTED]);
    const variantId = await makeVariant(rig, { shop: open });
    await placeMany(open, variantId, 12);
    expect(await alerts(open)).toEqual([]);
    expect(await cycles(open)).toEqual([{ cycle: '2027-01-05', used: 12, overage: 0 }]);
  });
});

describe('the cycle', () => {
  it('starts from the plan day and the count starts from zero with the next one, alerting again', async () => {
    const { shop, variantId } = await shopOnPlan();
    await placeMany(shop, variantId, ALLOWANCE + 1);
    expect((await alerts(shop)).map((a) => a.threshold)).toEqual([80, 100]);

    // The 4th of February is still the cycle of the 5th of January; the 5th is the next.
    rig.advance(25 * DAY_MS + 12 * 60 * 60 * 1000);
    await placeMany(shop, variantId, 1);
    expect(await cycles(shop)).toEqual([{ cycle: '2027-01-05', used: ALLOWANCE + 2, overage: 2 }]);
    rig.advance(DAY_MS);
    await placeMany(shop, variantId, 1);
    expect(await cycles(shop)).toEqual([
      { cycle: '2027-01-05', used: ALLOWANCE + 2, overage: 2 },
      { cycle: '2027-02-05', used: 1, overage: 0 },
    ]);
    expect((await alerts(shop)).map((a) => a.threshold)).toEqual([80, 100]);

    await placeMany(shop, variantId, 7);
    expect((await alerts(shop)).map((a) => a.threshold)).toEqual([80, 100, 80]);
  });

  it('counts an order that was rejected or expired, and does not give it back', async () => {
    const { shop, variantId } = await shopOnPlan();
    const rejected = await place(rig, { variantId, storeId: shop.storeId });
    await rig.orders.perform(shop.owner, rejected.orderId, { action: 'reject' });
    await place(rig, { variantId, storeId: shop.storeId });
    rig.advance(24 * 60 * 60 * 1000);
    expect((await rig.orders.expireDue()).expired).toBeGreaterThanOrEqual(1);
    expect((await cycles(shop)).map((c) => [c.used, c.overage])).toEqual([[2, 0]]);
  });

  it('is its own count for each store, whatever the other stores do', async () => {
    const a = await shopOnPlan();
    const b = await shopOnPlan();
    await placeMany(a.shop, a.variantId, 9);
    await placeMany(b.shop, b.variantId, 2);
    expect(await alerts(b.shop)).toEqual([]);
    expect((await cycles(b.shop))[0]?.used).toBe(2);
  });
});
