// SHP-13: the checkout page shows the zone's methods with their fees, pickup from the store and the windows, in both languages; each
// choice is a button of the order form (the page has no script); what the shopper pressed is what the order is made with; and the
// tracking page shows every parcel of an order that went in more than one, with the way it reaches the shopper.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dayOf } from '../../src/modules/checkout/application/delivery.ts';
import { freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, keyOf, seenTotalOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;
let expressId: string;
let branchId: string;
let pickupSlotId: string;
let deliverySlotId: string;
beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
  const setup = kit.rig.service.shipping;
  const express = await setup.createMethod(shop.owner, shop.zoneId, { nameAr: 'سريع', nameEn: 'Express', kind: 'fixed', feeMinor: '2500' });
  expressId = express.id;
  // A weight method that serves only light carts: this cart (one 4500 shirt, no weight) is light, the heavy cart is not.
  await setup.createMethod(shop.owner, shop.zoneId, { nameAr: 'خفيف', nameEn: 'Light', kind: 'weight', bands: [{ upTo: '500', feeMinor: '300' }] });
  const branch = await setup.createLocation(shop.owner, { nameAr: 'فرع العليا', nameEn: 'Olaya branch', address: 'Olaya St 12', hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '09:00', closes: '21:00' })) });
  branchId = branch.id;
  const day = (plus: number): string => dayOf(new Date(kit.rig.clock.now().getTime() + plus * 86_400_000));
  pickupSlotId = (await setup.createSlots(shop.owner, { kind: 'pickup', locationId: branchId, date: day(2), starts: '10:00', ends: '11:00', capacity: 2 }))[0]?.id ?? '';
  deliverySlotId = (await setup.createSlots(shop.owner, { kind: 'delivery', date: day(3), starts: '14:00', ends: '16:00', capacity: 2 }))[0]?.id ?? '';
});
afterAll(async () => {
  await kit.close();
});

const DETAILS = { name: 'سعد', city: 'جدة', line1: 'شارع التحلية 12' };
/** The shopper's typed fields; every order a new phone (an hourly cap counts them per phone). */
const typedBy = (): Record<string, string> => ({ ...DETAILS, phone: freshPhone() });

/** What a browser posts from the page's order form: its hidden fields, what was typed, and the button pressed. */
function post(html: string, typed: Readonly<Record<string, string>>): Record<string, string> {
  const form = /<form method="post"[^>]*>([\s\S]*?)<\/form>/u.exec(html);
  if (form?.[1] === undefined) throw new Error('the page has no order form');
  const fields: Record<string, string> = {};
  for (const input of form[1].matchAll(/<input[^>]*type="hidden"[^>]*>/gu)) {
    const name = /name="([^"]+)"/u.exec(input[0])?.[1];
    if (name !== undefined) fields[name] = /value="([^"]*)"/u.exec(input[0])?.[1] ?? '';
  }
  return { ...fields, ...typed };
}
const hiddenOf = (html: string, name: string): string => new RegExp(`<input type="hidden" name="${name}" value="([^"]*)"`, 'u').exec(html)?.[1] ?? '<missing>';
const isPressable = (html: string, name: string, value: string): boolean => html.includes(`name="${name}" value="${value}"`);

async function open(target: Shop = shop, query = ''): Promise<{ path: string; page: string }> {
  const path = await kit.checkout(target, await kit.cart(target));
  return { path, page: (await kit.get(CHECKOUT_HOST, path + query)).body };
}
async function lastOrder(target: Shop = shop): Promise<Record<string, unknown>> {
  const r = await kit.rig.catalog.stores.td.admin.query('SELECT id, number::text, total_minor::text, delivery_minor::text, delivery_method_name_en, delivery_rate_kind, fulfilment_mode, pickup_name_en, slot_id, slot_starts::text FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [target.storeId]);
  return Object.fromEntries(Object.entries(r.rows[0] ?? {}));
}

describe('SHP-13: the methods of the zone', () => {
  it('lists the methods that serve the cart with their fees, the zone\'s own first, and not the one that does not serve it', async () => {
    const { page } = await open(shop, '?lang=en');
    expect(page).toContain('Express');
    expect(page).toContain('25.00');
    // The cart weighs nothing, so the weight method serves it; make the cart heavy and it goes.
    expect(page).toContain('Light');
    await kit.rig.catalog.stores.td.admin.query('UPDATE catalog_variants SET weight_grams = 900 WHERE id = $1', [shop.variant.variantId]);
    const heavy = (await open(shop, '?lang=en')).page;
    expect(heavy).not.toContain('Light');
    expect(heavy).toContain('Express');
    await kit.rig.catalog.stores.td.admin.query('UPDATE catalog_variants SET weight_grams = NULL WHERE id = $1', [shop.variant.variantId]);
  });

  it('prices the total by the method pressed, keeps what was typed, and the order is made with that method', async () => {
    const { path, page } = await open();
    const defaultTotal = seenTotalOf(page);
    expect(defaultTotal).toBe('5500');
    const chosen = await kit.post(CHECKOUT_HOST, path, post(page, { ...typedBy(), pick_delivery_method: expressId }));
    expect(chosen.statusCode).toBe(200);
    expect(seenTotalOf(chosen.body)).toBe('7000');
    expect(hiddenOf(chosen.body, 'method_id')).toBe(expressId);
    expect(chosen.body).toContain('name="pick_delivery_method" value="default"');
    expect(chosen.body).toContain(`value="${DETAILS.city}"`);
    const placed = await kit.post(CHECKOUT_HOST, path, post(chosen.body, typedBy()));
    expect(placed.statusCode).toBe(303);
    expect(await lastOrder()).toMatchObject({ delivery_method_name_en: 'Express', delivery_minor: '2500', total_minor: '7000', fulfilment_mode: 'delivery' });
  });

  it('goes back to the zone\'s own method with the default button', async () => {
    const { path, page } = await open();
    const express = await kit.post(CHECKOUT_HOST, path, post(page, { pick_delivery_method: expressId }));
    const back = await kit.post(CHECKOUT_HOST, path, post(express.body, { pick_delivery_method: 'default' }));
    expect(seenTotalOf(back.body)).toBe('5500');
    expect(hiddenOf(back.body, 'method_id')).toBe('');
  });

  it('refuses an order that names a method the cart cannot have, with the page again, and places nothing', async () => {
    const { path, page } = await open();
    const before = await kit.orderCount(shop);
    const forged = await kit.post(CHECKOUT_HOST, path, { ...post(page, typedBy()), method_id: '00000000-0000-4000-8000-000000000000', seen_total: '' });
    expect(forged.statusCode).toBeGreaterThanOrEqual(400);
    expect(forged.statusCode).toBeLessThan(500);
    expect(await kit.orderCount(shop)).toBe(before);
  });
});

describe('SHP-13: pickup from the store', () => {
  it('shows the place and its windows after the press, drops the delivery fee, and asks for a window before placing', async () => {
    const { path, page } = await open();
    expect(isPressable(page, 'pick_pickup', branchId)).toBe(true);
    expect(page).toContain('Olaya St 12');
    const picked = await kit.post(CHECKOUT_HOST, path, post(page, { ...typedBy(), pick_pickup: branchId }));
    expect(picked.statusCode).toBe(200);
    expect(seenTotalOf(picked.body)).toBe('4500');
    expect(hiddenOf(picked.body, 'pickup_id')).toBe(branchId);
    expect(isPressable(picked.body, 'pick_slot', pickupSlotId)).toBe(true);
    // The zone is still a button: the shopper can go back to delivery.
    expect(isPressable(picked.body, 'pick_zone', shop.zoneId)).toBe(true);
    const before = await kit.orderCount(shop);
    const noWindow = await kit.post(CHECKOUT_HOST, path, post(picked.body, typedBy()));
    expect(noWindow.statusCode).toBe(400);
    expect(noWindow.body).toContain('role="alert"');
    expect(await kit.orderCount(shop)).toBe(before);
  });

  it('makes the order with the place and the window pressed, no delivery fee, and gives the window one place less', async () => {
    const { path, page } = await open();
    const picked = await kit.post(CHECKOUT_HOST, path, post(page, { pick_pickup: branchId }));
    const windowed = await kit.post(CHECKOUT_HOST, path, post(picked.body, { ...typedBy(), pick_slot: pickupSlotId }));
    expect(hiddenOf(windowed.body, 'slot_id')).toBe(pickupSlotId);
    const placed = await kit.post(CHECKOUT_HOST, path, post(windowed.body, typedBy()));
    expect(placed.statusCode).toBe(303);
    expect(await lastOrder()).toMatchObject({ fulfilment_mode: 'pickup', pickup_name_en: 'Olaya branch', delivery_minor: '0', total_minor: '4500', delivery_rate_kind: 'pickup', slot_starts: '10:00:00' });
    expect((await kit.rig.catalog.stores.td.admin.query('SELECT booked FROM delivery_slots WHERE id = $1', [pickupSlotId])).rows[0]).toEqual({ booked: 1 });
  });

  it('returns to delivery with a zone button, and the window of the pickup goes with the pickup', async () => {
    const { path, page } = await open();
    const picked = await kit.post(CHECKOUT_HOST, path, post(page, { pick_pickup: branchId }));
    const windowed = await kit.post(CHECKOUT_HOST, path, post(picked.body, { pick_slot: pickupSlotId }));
    const back = await kit.post(CHECKOUT_HOST, path, post(windowed.body, { pick_zone: shop.zoneId }));
    expect(hiddenOf(back.body, 'pickup_id')).toBe('');
    expect(seenTotalOf(back.body)).toBe('5500');
    expect(isPressable(back.body, 'pick_slot', pickupSlotId)).toBe(false);
  });
});

describe('SHP-13: the delivery windows', () => {
  it('offers the windows of delivery, optional, and books the one pressed', async () => {
    const { path, page } = await open();
    expect(isPressable(page, 'pick_slot', deliverySlotId)).toBe(true);
    const windowed = await kit.post(CHECKOUT_HOST, path, post(page, { pick_slot: deliverySlotId }));
    const placed = await kit.post(CHECKOUT_HOST, path, post(windowed.body, typedBy()));
    expect(placed.statusCode).toBe(303);
    expect(await lastOrder()).toMatchObject({ slot_starts: '14:00:00', fulfilment_mode: 'delivery' });
    // Another order without a window is fine.
    const second = await open();
    expect((await kit.post(CHECKOUT_HOST, second.path, post(second.page, typedBy()))).statusCode).toBe(303);
  });

  it('tells the shopper a window that filled up meanwhile is full, and keeps what they typed', async () => {
    const { path, page } = await open();
    const windowed = await kit.post(CHECKOUT_HOST, path, post(page, { pick_slot: deliverySlotId }));
    await kit.rig.catalog.stores.td.admin.query('UPDATE delivery_slots SET booked = capacity WHERE id = $1', [deliverySlotId]);
    const before = await kit.orderCount(shop);
    const refused = await kit.post(CHECKOUT_HOST, path, post(windowed.body, typedBy()));
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toContain(`value="${DETAILS.line1}"`);
    expect(await kit.orderCount(shop)).toBe(before);
  });
});

describe('SHP-13: both languages and both directions', () => {
  it('words the choices in Arabic by default and in English on request', async () => {
    const ar = await open(shop, '');
    expect(ar.page).toContain('طريقة التوصيل');
    expect(ar.page).toContain('أو الاستلام من المتجر');
    expect(ar.page).toContain('dir="rtl"');
    expect(ar.page).toContain('سريع');
    const en = (await kit.get(CHECKOUT_HOST, `${ar.path}?lang=en`)).body;
    expect(en).toContain('Delivery method');
    expect(en).toContain('Or collect from the store');
    expect(en).toContain('dir="ltr"');
    expect(en).toContain('Express');
    expect(en).not.toContain('طريقة التوصيل');
  });
});

async function placeOrder(target: Shop = shop, quantity = 2): Promise<{ tracking: string; orderId: string }> {
  const path = await kit.checkout(target, await kit.cart(target, quantity));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  const reply = await kit.post(CHECKOUT_HOST, path, { idempotency_key: key, ...DETAILS, phone: freshPhone(), zone_id: target.zoneId, payment_method: 'cod' });
  const order = await lastOrder(target);
  return { tracking: String(reply.headers['location']), orderId: String(order['id']) };
}

describe('SHP-13: the tracking page', () => {
  it('shows every parcel of an order that went in two, with where each stands and what is in it', async () => {
    const p = await placeOrder();
    await kit.orders.perform(shop.owner, p.orderId, { action: 'confirm' });
    const detail = await kit.orders.getOrder(shop.owner, p.orderId);
    const line = detail.lines[0]?.id ?? '';
    await kit.orders.splitShipment(shop.owner, p.orderId, detail.shipments[0]?.id ?? '', [{ orderLineId: line, quantity: 1 }]);
    const [first, second] = (await kit.orders.getOrder(shop.owner, p.orderId)).shipments;
    await kit.orders.performShipment(shop.owner, p.orderId, first?.id ?? '', { action: 'ship', courierName: 'Aramex', trackingNumber: 'AR-77' });
    expect(second).toBeDefined();
    const en = (await kit.get(CHECKOUT_HOST, `${p.tracking}?lang=en`)).body;
    expect(en).toContain('The parcels of your order');
    expect(en).toContain('Parcel 1');
    expect(en).toContain('Parcel 2');
    expect(en).toContain('Aramex');
    expect(en).toContain('AR-77');
    expect(en).toContain('On its way to you');
    expect(en).toContain('Not prepared yet');
    const ar = (await kit.get(CHECKOUT_HOST, `${p.tracking}?lang=ar`)).body;
    expect(ar).toContain('شحنات الطلب');
    expect(ar).toContain('الشحنة 2');
  });

  it('lists no parcels for an order that is one, and says how it is delivered', async () => {
    const p = await placeOrder(shop, 1);
    const page = (await kit.get(CHECKOUT_HOST, `${p.tracking}?lang=en`)).body;
    expect(page).not.toContain('The parcels of your order');
    expect(page).toContain('Delivery method');
  });

  it('says where to collect a pickup order and when', async () => {
    const { path, page } = await open();
    const picked = await kit.post(CHECKOUT_HOST, path, post(page, { pick_pickup: branchId }));
    const windowed = await kit.post(CHECKOUT_HOST, path, post(picked.body, { pick_slot: pickupSlotId }));
    const done = await kit.post(CHECKOUT_HOST, path, post(windowed.body, typedBy()));
    const tracking = (await kit.get(CHECKOUT_HOST, `${String(done.headers['location'])}?lang=en`)).body;
    expect(tracking).toContain('Collect from: Olaya branch');
    expect(tracking).toContain('Olaya St 12');
    expect(tracking).toMatch(/Time: \d{4}-\d{2}-\d{2} 10:00-11:00/u);
  });
});
