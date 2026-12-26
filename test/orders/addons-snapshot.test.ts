// CAT-16: an order line keeps a copy of what was chosen (the add-ons' names and price differences, the note, the unit), so a later
// edit of the product or its add-ons never changes an order already made. The same variant with other add-ons is two lines of the order,
// and the stock of both is taken. Placed through the real checkout hold, the way the storefront does.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, type Actor } from '../../src/kernel/actor.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createOrdersService, type OrdersService, type PlaceOrderInput } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { burgerVia, type Burger } from '../checkout/addons-support.ts';
import { createCheckoutRig, seedZone, type CheckoutRig, type CheckoutShop } from '../checkout/kit.ts';
import { freshIp, freshPhone } from './kit.ts';

let rig: CheckoutRig;
let shop: CheckoutShop;
let orders: OrdersService;
let zoneId: string;
let item: Burger;
let staff: Actor;

beforeAll(async () => {
  rig = await createCheckoutRig();
  shop = await rig.newShop();
  zoneId = await seedZone(rig, shop, { feeMinor: 500n });
  const td = rig.catalog.stores.td;
  orders = createOrdersService({ repository: createPostgresOrders(td.db, createCheckoutHold({ data: postgresHoldData, clock: rig.clock }), rig.clock), clock: rig.clock });
  item = await burgerVia(rig.catalog.catalog, shop.owner, { priceMinor: 4000n, stock: 20 });
  staff = { kind: 'staff', id: randomUUID(), storeId: shop.storeId, scopes: new Set(OWNER_SCOPES) };
});

afterAll(async () => {
  await rig.close();
});

function input(lines: PlaceOrderInput['request']['lines']): PlaceOrderInput {
  return {
    storeId: shop.storeId,
    checkoutSession: randomUUID(),
    idempotencyKey: randomUUID(),
    ip: freshIp(),
    channel: 'online_store',
    language: 'ar',
    customer: { name: 'سعد', phone: freshPhone() },
    address: { city: 'الرياض', line1: 'شارع الملك فهد، مبنى 4' },
    request: { lines, zoneId, paymentMethod: 'cod' },
  };
}

const stockOf = async (): Promise<number | undefined> => (await rig.catalog.stores.td.admin.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [item.variantId])).rows[0]?.available;

describe('an order line keeps what was chosen', () => {
  it('copies the add-ons, the note and the price into the line, with the add-ons inside the unit price', async () => {
    const placed = await orders.placeOrder(input([{ variantId: item.variantId, quantity: 2, addonOptionIds: [item.option.Large ?? '', item.option.Cheese ?? ''], note: 'no onions' }]));
    const order = await orders.getOrder(staff, placed.orderId);
    const line = order.lines[0];
    expect(line).toMatchObject({ quantity: 2, unitPriceMinor: '4800', lineTotalMinor: '9600', note: 'no onions' });
    expect(line?.addons).toEqual([
      { groupNameAr: 'الحجم', groupNameEn: 'Size', nameAr: 'كبير', nameEn: 'Large', deltaMinor: '500' },
      { groupNameAr: 'إضافات', groupNameEn: 'Extras', nameAr: 'جبن', nameEn: 'Cheese', deltaMinor: '300' },
    ]);
    const row = await rig.catalog.stores.td.admin.query<{ addons_minor: string; unit_price_minor: string }>('SELECT addons_minor::text, unit_price_minor::text FROM order_lines WHERE order_id = $1', [placed.orderId]);
    expect(row.rows[0]).toEqual({ addons_minor: '800', unit_price_minor: '4800' });
  });

  it('is not changed by a later edit of the product, its price or its add-ons', async () => {
    const own = await burgerVia(rig.catalog.catalog, shop.owner, { priceMinor: 1000n, stock: 5 });
    const placed = await orders.placeOrder(input([{ variantId: own.variantId, quantity: 1, addonOptionIds: [own.option.Medium ?? '', own.option.Egg ?? ''] }]));
    const before = await orders.getOrder(staff, placed.orderId);
    await rig.setPrice(shop, own, 9999n);
    await rig.catalog.catalog.updateProduct(shop.owner, own.productId, { titleEn: 'Renamed', titleAr: 'اسم جديد' });
    await rig.catalog.catalog.setAddons(shop.owner, own.productId, []);
    const after = await orders.getOrder(staff, placed.orderId);
    expect(after.lines).toEqual(before.lines);
    expect(after.totalMinor).toBe(before.totalMinor);
    expect(after.lines[0]).toMatchObject({ unitPriceMinor: '1250', titleEn: 'Shirt' });
    expect(after.lines[0]?.addons?.map((a) => a.nameEn)).toEqual(['Medium', 'Egg']);
  });

  it('shows the add-ons and the note on the shopper\'s tracking page data', async () => {
    const placed = await orders.placeOrder(input([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? ''], note: 'ring the bell' }]));
    const view = await orders.trackOrder({ storeId: shop.storeId, ip: freshIp(), query: { token: placed.trackingToken } });
    expect(view.lines[0]).toMatchObject({ note: 'ring the bell' });
    expect(view.lines[0]?.addons?.[0]).toMatchObject({ nameEn: 'Medium' });
  });
});

describe('two lines of one variant', () => {
  it('stay two lines of the order, each with its own add-ons, and both take stock', async () => {
    const before = await stockOf();
    const placed = await orders.placeOrder(
      input([
        { variantId: item.variantId, quantity: 2, addonOptionIds: [item.option.Medium ?? ''] },
        { variantId: item.variantId, quantity: 3, addonOptionIds: [item.option.Large ?? ''] },
      ]),
    );
    const order = await orders.getOrder(staff, placed.orderId);
    expect(order.lines).toHaveLength(2);
    expect(order.lines.map((l) => [l.quantity, l.unitPriceMinor])).toEqual(expect.arrayContaining([[2, '4000'], [3, '4500']]));
    expect(await stockOf()).toBe((before ?? 0) - 5);
  });

  it('merges the same variant, add-ons and note named twice into one line', async () => {
    const placed = await orders.placeOrder(
      input([
        { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? '', item.option.Egg ?? ''] },
        { variantId: item.variantId, quantity: 2, addonOptionIds: [item.option.Egg ?? '', item.option.Medium ?? ''] },
      ]),
    );
    const order = await orders.getOrder(staff, placed.orderId);
    expect(order.lines.map((l) => l.quantity)).toEqual([3]);
  });

  it('gives the stock of every line back when the order is cancelled', async () => {
    const before = await stockOf();
    const placed = await orders.placeOrder(
      input([
        { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Medium ?? ''] },
        { variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Large ?? ''] },
      ]),
    );
    expect(await stockOf()).toBe((before ?? 0) - 2);
    await orders.perform(staff, placed.orderId, { action: 'reject' });
    expect(await stockOf()).toBe(before);
  });
});

describe('a line the shopper could not make', () => {
  it('is refused with the hold\'s code and no stock is taken', async () => {
    const before = await stockOf();
    await expect(orders.placeOrder(input([{ variantId: item.variantId, quantity: 1, addonOptionIds: [item.option.Cheese ?? ''] }]))).rejects.toMatchObject({ code: 'checkout.addon_required' });
    expect(await stockOf()).toBe(before);
  });
});
