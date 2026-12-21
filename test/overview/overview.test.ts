// The panel home's numbers (spec 13.4, audit item 3): orders waiting for confirmation and the ones that waited past
// the reminders, the cash collected today and in the last seven days (in the store's own day), and the products
// that ran low. One read for one store; another store's rows never count.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIRM_LATE_HOURS } from '../../src/modules/orders/index.ts';
import { createOverviewService, LATE_AFTER_HOURS, type OverviewService } from '../../src/modules/overview/index.ts';
import { createPostgresOverview } from '../../src/modules/overview/infra/postgres-overview.ts';
import { actorWith, closeRig, completedOrder, createOrdersRig, DAY, HOUR_MS, makeShop, makeVariant, place, rowOf, type OrdersRig } from '../orders/kit.ts';

let rig: OrdersRig;
let overview: OverviewService;

beforeAll(async () => {
  rig = await createOrdersRig();
  // The service reads the same fixed clock the orders were made on.
  overview = createOverviewService({ repository: createPostgresOverview(rig.catalog.stores.td.db), clock: { now: () => rig.now() } });
});
afterAll(async () => {
  await closeRig(rig);
});

describe('orders waiting', () => {
  it('uses the same hour as the orders list the card opens', () => {
    expect(LATE_AFTER_HOURS).toBe(CONFIRM_LATE_HOURS);
  });

  it('counts the pending ones, and as late those that waited longer than the last reminder (12 hours)', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    await place(rig, { variantId, storeId: shop.storeId });
    await place(rig, { variantId, storeId: shop.storeId });
    rig.advance(13 * HOUR_MS);
    await place(rig, { variantId, storeId: shop.storeId });
    const view = await overview.read(shop.owner);
    expect(view.awaiting).toEqual({ count: 3, late: 2 });
    expect(view.lateAfterHours).toBe(12);
  });

  it('does not count an order that was answered, and counts nothing of another store', async () => {
    const shop = await makeShop(rig.catalog);
    const other = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    const theirs = await makeVariant(rig, { shop: other });
    const placed = await place(rig, { variantId, storeId: shop.storeId });
    await place(rig, { variantId: theirs, storeId: other.storeId });
    await rig.orders.perform(shop.owner, placed.orderId, { action: 'confirm' });
    expect((await overview.read(shop.owner)).awaiting).toEqual({ count: 0, late: 0 });
    expect((await overview.read(other.owner)).awaiting.count).toBe(1);
  });
});

describe('sales', () => {
  it('adds the collected cash of the store day and of the last seven days, in the store currency, and leaves out refunded and older money', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    rig.advance(5 * DAY);
    const mid = await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    rig.advance(3 * DAY);
    const today = await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    const refunded = await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    await rig.orders.perform(shop.owner, refunded, { action: 'return_after', refundedToCustomer: true });
    const minor = async (id: string): Promise<bigint> => BigInt((await rowOf(rig, id)).total_minor);

    const view = await overview.read(shop.owner);
    expect(view.currency).toBe('SAR');
    expect(view.sales.today).toEqual({ minor: String(await minor(today)), orders: 1 });
    expect(view.sales.week).toEqual({ minor: String((await minor(today)) + (await minor(mid))), orders: 2 });
  });

  it('cuts the day where the store\'s own day starts, not at midnight UTC', async () => {
    const shop = await makeShop(rig.catalog);
    const variantId = await makeVariant(rig, { shop });
    // Collected at 22:00 UTC, which is 01:00 the next day in Riyadh; read at 00:30 UTC, 03:30 there: the same store day.
    const here = rig.now();
    rig.advance(Date.UTC(here.getUTCFullYear(), here.getUTCMonth(), here.getUTCDate(), 22) - here.getTime() + (here.getUTCHours() >= 22 ? DAY : 0));
    const late = await completedOrder({ ...rig, shop, owner: shop.owner }, variantId);
    rig.advance(2.5 * HOUR_MS);
    const view = await overview.read(shop.owner);
    const total = BigInt((await rowOf(rig, late)).total_minor);
    expect(view.sales.today).toEqual({ minor: String(total), orders: 1 });
    expect(view.timeZone).toBe('Asia/Riyadh');
  });

  it('is zero for a store with no order', async () => {
    const shop = await makeShop(rig.catalog);
    const view = await overview.read(shop.owner);
    expect(view.sales).toEqual({ today: { minor: '0', orders: 0 }, week: { minor: '0', orders: 0 } });
    expect(view.awaiting).toEqual({ count: 0, late: 0 });
    expect(view.lowStock).toEqual({ count: 0, items: [] });
  });
});

/** The kit makes draft products; only a product on sale is worth a warning. */
const sell = (storeId: string): Promise<unknown> => rig.admin.query("UPDATE catalog_products SET status = 'active' WHERE store_id = $1", [storeId]);

describe('low stock', () => {
  it('says nothing about a draft product', async () => {
    const shop = await makeShop(rig.catalog);
    await makeVariant(rig, { shop, stock: 0 });
    expect((await overview.read(shop.owner)).lowStock.count).toBe(0);
  });

  it('lists the tracked variants at or below their own threshold, or 3 when none is set, and not the untracked or the ample', async () => {
    const shop = await makeShop(rig.catalog);
    const ample = await makeVariant(rig, { shop, stock: 40 });
    const low = await makeVariant(rig, { shop, stock: 3 });
    const gone = await makeVariant(rig, { shop, stock: 0 });
    const custom = await makeVariant(rig, { shop, stock: 8 });
    await rig.catalog.catalog.setStock(shop.owner, { variantId: custom, available: 8, lowThreshold: 10 });
    await makeVariant(rig, { shop });
    await sell(shop.storeId);
    const view = await overview.read(shop.owner);
    const ids = view.lowStock.items.map((i) => i.variantId);
    expect(view.lowStock.count).toBe(3);
    expect(ids.toSorted()).toEqual([low, gone, custom].toSorted());
    expect(ids).not.toContain(ample);
    expect(view.lowStock.items.find((i) => i.variantId === gone)).toMatchObject({ available: 0, threshold: 3 });
    expect(view.lowStock.items.find((i) => i.variantId === custom)).toMatchObject({ available: 8, threshold: 10 });
    // The emptiest first, so the card's list begins with what is already gone.
    expect(view.lowStock.items[0]?.variantId).toBe(gone);
  });

  it('keeps the list short and the count whole', async () => {
    const shop = await makeShop(rig.catalog);
    for (let i = 0; i < 24; i += 1) await makeVariant(rig, { shop, stock: 1 });
    await sell(shop.storeId);
    const view = await overview.read(shop.owner);
    expect(view.lowStock.count).toBe(24);
    expect(view.lowStock.items).toHaveLength(20);
  });
});

describe('who may read it', () => {
  it('needs the right to read orders, and a stock-only reader is refused', async () => {
    const shop = await makeShop(rig.catalog);
    await expect(overview.read(actorWith(shop, ['read_inventory']))).rejects.toMatchObject({ code: 'actor.scope_missing' });
    await expect(overview.read(actorWith(shop, ['read_orders']))).resolves.toMatchObject({ lowStock: { count: 0 } });
    await expect(overview.read(undefined)).rejects.toMatchObject({ code: 'actor.missing' });
  });
});
