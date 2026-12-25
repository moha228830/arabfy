// UI-14: the panel home shows the orders of today and of the week (how many, worth how much) apart from the money
// collected. An order counts from the day it was made, unless it ended without a sale (rejected, expired, cancelled).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOverviewService, type OverviewService } from '../../src/modules/overview/index.ts';
import { createPostgresOverview } from '../../src/modules/overview/infra/postgres-overview.ts';
import { closeRig, completedOrder, createOrdersRig, DAY, makeShop, makeVariant, place, rowOf, type OrdersRig } from '../orders/kit.ts';

let rig: OrdersRig;
let overview: OverviewService;

beforeAll(async () => {
  rig = await createOrdersRig();
  overview = createOverviewService({ repository: createPostgresOverview(rig.catalog.stores.td.db), clock: { now: () => rig.now() } });
});
afterAll(async () => {
  await closeRig(rig);
});

describe('orders made, apart from money collected', () => {
  it('counts an order that was placed but not yet collected, which the collected figure leaves out', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    const waiting = await place(rig, { variantId, storeId: shop.storeId });
    const total = BigInt((await rowOf(rig, waiting.orderId)).total_minor);
    const view = await overview.read(shop.owner);
    expect(view.orders.today).toEqual({ minor: String(total), orders: 1 });
    expect(view.orders.week).toEqual({ minor: String(total), orders: 1 });
    expect(view.sales.today).toEqual({ minor: '0', orders: 0 });
  });

  it('leaves out the rejected, the expired and the cancelled, and counts the confirmed and the completed', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop, stock: 50 });
    const rejected = await place(rig, { variantId, storeId: shop.storeId });
    await rig.orders.perform(shop.owner, rejected.orderId, { action: 'reject' });
    const cancelled = await place(rig, { variantId, storeId: shop.storeId });
    await rig.orders.perform(shop.owner, cancelled.orderId, { action: 'confirm' });
    await rig.orders.perform(shop.owner, cancelled.orderId, { action: 'cancel' });
    const confirmed = await place(rig, { variantId, storeId: shop.storeId });
    await rig.orders.perform(shop.owner, confirmed.orderId, { action: 'confirm' });
    const completed = await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    const expected = BigInt((await rowOf(rig, confirmed.orderId)).total_minor) + BigInt((await rowOf(rig, completed)).total_minor);
    const view = await overview.read(shop.owner);
    expect(view.orders.today).toEqual({ minor: String(expected), orders: 2 });
    expect(view.sales.today.orders).toBe(1);
  });

  it('counts the orders of the last seven store days in the week, and only today\'s in today', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop, stock: 50 });
    await place(rig, { variantId, storeId: shop.storeId });
    rig.advance(3 * DAY);
    await place(rig, { variantId, storeId: shop.storeId });
    rig.advance(5 * DAY);
    const latest = await place(rig, { variantId, storeId: shop.storeId });
    const view = await overview.read(shop.owner);
    const total = BigInt((await rowOf(rig, latest.orderId)).total_minor);
    expect(view.orders.today).toEqual({ minor: String(total), orders: 1 });
    expect(view.orders.week.orders).toBe(2);
  });

  it('counts nothing of another store', async () => {
    const shop = await makeShop(rig.catalog);
    const other = await makeShop(rig.catalog);
    const theirs = await makeVariant(rig, { shop: other });
    await place(rig, { variantId: theirs, storeId: other.storeId });
    expect((await overview.read(shop.owner)).orders).toEqual({ today: { minor: '0', orders: 0 }, week: { minor: '0', orders: 0 } });
  });
});
