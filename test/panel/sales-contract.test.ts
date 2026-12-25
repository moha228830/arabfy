// The sales screens against the REAL server (spec 10): the panel's own typed client (its paths, its request
// builders, its Zod schemas) is pointed at the real merchant API with the real identity, stores, catalog, checkout
// and orders modules on Postgres. Every call the orders, coupons, zones and checkout groups make is sent with the
// body the panel builds, and every answer is parsed by the panel's schema for it. A refused request or a parse
// failure here is a defect between the panel and the server, never a flaw of a hand-written mock.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError, createHttp } from '../../apps/panel/src/api/http.ts';
import { createApi, type Api, type OrderAction } from '../../apps/panel/src/api/api.ts';
import { EMPTY_FORM, actionBody, needsOf, type ActionForm } from '../../apps/panel/src/lib/orders.ts';
import { blockBody, codBody, couponBody, orderSettingsBody, zoneBody } from '../../apps/panel/src/lib/sales-forms.ts';
import { FULFILMENT_STATUSES, ORDER_STATUSES, PAYMENT_STATUSES } from '../../src/modules/orders/domain/machines.ts';
import { isMessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { createSalesKit, type SalesKit } from './sales-kit.ts';
import { COUPON, detail, sheetOf, summary, ZONE } from './sales-fixtures.ts';

let kit: SalesKit;
let api: Api;
let zoneId: string;
let variantId: string;

/** Every call, with the raw answer named when the panel could not read it: the field that differs is in that body. */
async function seen<T>(label: string, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    const last = kit.log.at(-1);
    if (error instanceof ApiError) throw new Error(`${label}: ${error.code} ${String(error.status)} ${error.message} | ${last?.method ?? ''} ${last?.url ?? ''} -> ${String(last?.status)} ${last?.body ?? ''}`, { cause: error });
    throw error;
  }
}

const keys = (value: unknown): string[] => Object.keys(z.record(z.string(), z.unknown()).parse(value)).toSorted();

/** What the panel does when a merchant presses an action button: its own table of needs, its own body. */
async function act(orderId: string, action: OrderAction, form: Partial<ActionForm> = {}) {
  const order = await seen('get before action', api.orders.get(kit.storeId, orderId));
  const body = actionBody(needsOf(action, order), { ...EMPTY_FORM, ...form });
  return seen(`action ${action}`, api.orders.perform(kit.storeId, orderId, action, body));
}

async function placeAndDrive(options: { method?: 'cod' | 'manual'; couponCode?: string; quantity?: number; phone?: string }, steps: readonly [OrderAction, Partial<ActionForm>?][]) {
  const placed = await kit.place({ variantId, zoneId, ...options });
  for (const [action, form] of steps) await act(placed.orderId, action, form);
  return placed;
}

beforeAll(async () => {
  kit = await createSalesKit();
  api = createApi(createHttp({ fetch: kit.fetch, token: () => kit.token, language: () => 'ar' }));
  variantId = await kit.variant({ priceMinor: 10_000n, stock: 500 });
  const made = zoneBody({ nameAr: 'جدة', nameEn: 'Jeddah', fee: '15', freeThreshold: '1000', active: true }, 'SAR');
  if (!made.ok) throw new Error('zone form');
  zoneId = (await seen('create zone', api.zones.create(kit.storeId, made.body))).id;
});
afterAll(async () => {
  await kit.close();
});

describe('the settings the orders need (zones, coupons, checkout, order settings)', () => {
  it('creates, lists, updates and deletes a zone with the bodies the form builds', async () => {
    const form = { nameAr: 'الرياض', nameEn: '', fee: '20.50', freeThreshold: '', active: true };
    const made = zoneBody(form, 'SAR');
    if (!made.ok) throw new Error('zone form');
    const created = await seen('zone create', api.zones.create(kit.storeId, made.body));
    expect(created).toMatchObject({ nameAr: 'الرياض', feeMinor: '2050', freeThresholdMinor: null, active: true });
    const again = zoneBody({ ...form, nameEn: 'Riyadh', freeThreshold: '500', active: false }, 'SAR');
    if (!again.ok) throw new Error('zone form');
    const updated = await seen('zone update', api.zones.update(kit.storeId, created.id, again.body));
    expect(updated).toMatchObject({ nameEn: 'Riyadh', freeThresholdMinor: '50000', active: false });
    const listed = await seen('zone list', api.zones.list(kit.storeId, { limit: 100 }));
    expect(listed.items.map((zone) => zone.id)).toEqual(expect.arrayContaining([created.id, zoneId]));
    const paged = await seen('zone list page', api.zones.list(kit.storeId, { limit: 1 }));
    expect(paged.items).toHaveLength(1);
    expect(paged.next).toEqual(expect.any(String));
    await seen('zone list next', api.zones.list(kit.storeId, { limit: 1, cursor: paged.next ?? '' }));
    await seen('zone delete', api.zones.remove(kit.storeId, created.id));
  });

  it('creates, lists, updates and deletes coupons, percent and fixed', async () => {
    const percent = couponBody({ code: 'WELCOME10', kind: 'percent', percent: '10', amount: '', maxUses: '100', expires: '2099-12-31' }, 'SAR');
    const fixed = couponBody({ code: 'FIVE', kind: 'fixed', percent: '', amount: '5', maxUses: '', expires: '' }, 'SAR');
    if (!percent.ok || !fixed.ok) throw new Error('coupon form');
    const a = await seen('coupon create percent', api.coupons.create(kit.storeId, percent.body));
    const b = await seen('coupon create fixed', api.coupons.create(kit.storeId, fixed.body));
    expect(a).toMatchObject({ code: 'WELCOME10', kind: 'percent', maxUses: 100, usedCount: 0 });
    expect(b).toMatchObject({ kind: 'fixed', amountMinor: '500', percent: null, maxUses: null, expiresAt: null });
    const edited = couponBody({ code: 'FIVE5', kind: 'percent', percent: '5.5', amount: '', maxUses: '3', expires: '2099-01-01' }, 'SAR');
    if (!edited.ok) throw new Error('coupon form');
    await seen('coupon update', api.coupons.update(kit.storeId, b.id, edited.body));
    const listed = await seen('coupon list', api.coupons.list(kit.storeId, { limit: 100 }));
    expect(listed.items.map((c) => c.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const paged = await seen('coupon list page', api.coupons.list(kit.storeId, { limit: 1 }));
    expect(paged.next).toEqual(expect.any(String));
    await seen('coupon list next', api.coupons.list(kit.storeId, { limit: 1, cursor: paged.next ?? '' }));
    await seen('coupon delete', api.coupons.remove(kit.storeId, b.id));
  });

  it('reads and saves the checkout settings and the order settings', async () => {
    const cod = codBody({ enabled: true, fee: '3' }, 'SAR');
    if (!cod.ok) throw new Error('cod form');
    expect(await seen('checkout save', api.checkout.save(kit.storeId, cod.body))).toMatchObject({ codFeeEnabled: true, codFeeMinor: '300' });
    expect(await seen('checkout get', api.checkout.get(kit.storeId))).toMatchObject({ codFeeEnabled: true, codFeeMinor: '300' });
    const off = codBody({ enabled: false, fee: '' }, 'SAR');
    if (!off.ok) throw new Error('cod form');
    await seen('checkout off', api.checkout.save(kit.storeId, off.body));

    await seen('settings get', api.orders.settings(kit.storeId));
    const made = orderSettingsBody({ confirmTimeoutHours: '48', lineQuantityCap: '20', autoConfirm: false, manualPaymentInstructions: 'حوّل المبلغ إلى الحساب', manualPaymentInstructionsEn: 'Transfer to the account', whatsappButton: true, whatsappNumber: '+966500000001' });
    if (!made.ok) throw new Error('settings form');
    const saved = await seen('settings save', api.orders.saveSettings(kit.storeId, made.body));
    expect(saved).toEqual(made.body);
    expect(await seen('settings get', api.orders.settings(kit.storeId))).toEqual(made.body);
  });

  it('keeps the blocklist: add, list, remove', async () => {
    const made = blockBody({ phone: '0500000009', reason: 'مرتجعات متكررة' });
    const bare = blockBody({ phone: '0500000008', reason: '' });
    if (!made.ok || !bare.ok) throw new Error('block form');
    const one = await seen('block', api.orders.block(kit.storeId, made.body));
    const two = await seen('block bare', api.orders.block(kit.storeId, bare.body));
    expect(one).toMatchObject({ reason: 'مرتجعات متكررة' });
    expect(two.reason).toBe('');
    const listed = await seen('blocked', api.orders.blocked(kit.storeId));
    expect(listed.map((b) => b.id)).toEqual(expect.arrayContaining([one.id, two.id]));
    await seen('unblock', api.orders.unblock(kit.storeId, one.id));
    await seen('unblock', api.orders.unblock(kit.storeId, two.id));
  });
});

describe('orders placed through the real use case and moved by the panel\'s actions', () => {
  it('walks cash on delivery to completed: confirm, prepare, ship, deliver, collect', async () => {
    const placed = await placeAndDrive({}, [['confirm'], ['prepare'], ['ship', { courierName: 'Aramex', trackingNumber: 'A-1' }], ['deliver']]);
    const last = await act(placed.orderId, 'collect');
    expect(last).toMatchObject({ status: 'completed', paymentStatus: 'collected', courier: { name: 'Aramex', trackingNumber: 'A-1' } });
    expect(last.lines[0]).toMatchObject({ quantity: 1 });
    const history = await seen('history', api.orders.history(kit.storeId, placed.orderId));
    expect(history.length).toBeGreaterThan(4);
    expect(history.map((h) => h.action)).toEqual(expect.arrayContaining(['confirm', 'ship', 'collect']));
  });

  it('cancels a manual-paid order with the refund tick, rejects one, fails and retries a delivery, and sends one back', async () => {
    const manual = await placeAndDrive({ method: 'manual' }, [['confirm'], ['collect']]);
    const cancelled = await act(manual.orderId, 'cancel', { reason: 'طلب العميل', refunded: true });
    expect(cancelled).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' });
    expect(cancelled.refund).toMatchObject({ amountMinor: expect.any(String) });

    const pending = await kit.place({ variantId, zoneId });
    expect(await act(pending.orderId, 'reject', { reason: 'لا يوجد توصيل' })).toMatchObject({ status: 'rejected' });

    const failing = await placeAndDrive({}, [['confirm'], ['ship', { courierName: 'SMSA' }], ['fail', { reason: 'لا يرد' }]]);
    const retried = await act(failing.orderId, 'retry', { courierName: 'SMSA', trackingNumber: 'B-2' });
    expect(retried).toMatchObject({ fulfilmentStatus: 'out_for_delivery' });
    await act(failing.orderId, 'fail');
    expect(await act(failing.orderId, 'back')).toMatchObject({ fulfilmentStatus: 'returned_to_merchant' });
  });

  it('returns a completed order after delivery with the refund and the stock choice, and corrects a collect and a delivery', async () => {
    const done = await placeAndDrive({ quantity: 2 }, [['confirm'], ['ship'], ['deliver'], ['collect']]);
    const returned = await act(done.orderId, 'return_after', { reason: 'مقاس خاطئ', refunded: true, restock: true });
    expect(returned).toMatchObject({ status: 'returned', restocked: true });

    const fix = await placeAndDrive({}, [['confirm'], ['ship'], ['deliver'], ['collect']]);
    expect(await act(fix.orderId, 'fix_uncollect', { reason: 'خطأ في التحصيل' })).toMatchObject({ paymentStatus: 'pending' });
    expect(await act(fix.orderId, 'fix_undeliver', { reason: 'لم يصل' })).toMatchObject({ fulfilmentStatus: 'out_for_delivery' });
  });

  it('places an order with a coupon, a cash fee and a free-delivery threshold, and shows them as money text', async () => {
    const coupon = couponBody({ code: 'SAVE10', kind: 'percent', percent: '10', amount: '', maxUses: '', expires: '' }, 'SAR');
    const cod = codBody({ enabled: true, fee: '3' }, 'SAR');
    if (!coupon.ok || !cod.ok) throw new Error('form');
    await seen('coupon', api.coupons.create(kit.storeId, coupon.body));
    await seen('cod', api.checkout.save(kit.storeId, cod.body));
    const placed = await kit.place({ variantId, zoneId, couponCode: 'SAVE10' });
    const order = await seen('get', api.orders.get(kit.storeId, placed.orderId));
    expect(order).toMatchObject({ discountMinor: '1000', codFeeMinor: '300', phoneReturns: 0 });
    expect(order.address).toMatchObject({ city: 'جدة', line1: 'شارع الأمير سلطان' });
    expect(order.customer.name).toBe('سارة العلي');
    await seen('cod off', api.checkout.save(kit.storeId, { codFeeEnabled: false, codFeeMinor: '0' }));
  });
});

describe('every read the order screens make', () => {
  it('lists with each filter the panel sends (and the ones the server offers), and reads one order everywhere', async () => {
    const all = await seen('list', api.orders.list(kit.storeId, {}));
    expect(all.items.length).toBeGreaterThan(6);
    const paged = await seen('list page', api.orders.list(kit.storeId, { limit: 2 }));
    expect(paged).toMatchObject({ limit: 2 });
    expect(paged.next).toBeDefined();
    const second = await seen('list after', api.orders.list(kit.storeId, { limit: 2, ...(paged.next === undefined ? {} : { after: paged.next }) }));
    expect(second.items.map((o) => o.id)).not.toContain(paged.items[0]?.id);
    for (const status of ORDER_STATUSES) await seen(`status ${status}`, api.orders.list(kit.storeId, { status, limit: 50 }));
    for (const paymentStatus of PAYMENT_STATUSES) await seen(`payment ${paymentStatus}`, api.orders.list(kit.storeId, { paymentStatus, limit: 50 }));
    for (const fulfilmentStatus of FULFILMENT_STATUSES) await seen(`fulfilment ${fulfilmentStatus}`, api.orders.list(kit.storeId, { fulfilmentStatus }));
    await seen('overdue true', api.orders.list(kit.storeId, { overdue: true }));
    await seen('overdue false', api.orders.list(kit.storeId, { overdue: false }));
    const first = all.items[0];
    if (first === undefined) throw new Error('no orders');
    expect((await seen('by number', api.orders.list(kit.storeId, { number: first.number }))).items.map((o) => o.id)).toEqual([first.id]);
    expect((await seen('by phone', api.orders.list(kit.storeId, { phone: first.phone }))).items.map((o) => o.id)).toContain(first.id);
    const completed = await seen('completed', api.orders.list(kit.storeId, { status: 'completed', paymentStatus: 'collected' }));
    expect(completed.items.length).toBeGreaterThan(0);

    const id = first.id;
    const one = await seen('get', api.orders.get(kit.storeId, id));
    const sheet = await seen('sheet', api.orders.sheet(kit.storeId, id));
    expect(sheet.order.id).toBe(one.id);
    expect(sheet.notAnInvoice.en).toBe('Not a tax invoice');
    await seen('history', api.orders.history(kit.storeId, id));
    for (const kind of ['confirm', 'update'] as const) expect((await seen(`whatsapp ${kind}`, api.orders.whatsapp(kit.storeId, id, kind))).url).toContain('https://wa.me/');
  });

  it('names every action, actor and machine the history carries in the panel\'s own words', async () => {
    const all = await seen('list', api.orders.list(kit.storeId, { limit: 100 }));
    const words = { action: new Set<string>(), actorKind: new Set<string>(), machine: new Set<string>() };
    for (const order of all.items) {
      for (const entry of await seen('history', api.orders.history(kit.storeId, order.id))) {
        words.action.add(entry.action);
        words.actorKind.add(entry.actorKind);
        words.machine.add(entry.machine);
      }
    }
    const missing = [...words.action].filter((w) => !isMessageKey(`oaction.${w}`)).map((w) => `oaction.${w}`)
      .concat([...words.actorKind].filter((w) => !isMessageKey(`actor.${w}`)).map((w) => `actor.${w}`))
      .concat([...words.machine].filter((w) => !isMessageKey(`order.machine.${w}`)).map((w) => `order.machine.${w}`));
    expect(missing).toEqual([]);
  });

  it('lists what is to collect with the money due', async () => {
    const placed = await placeAndDrive({}, [['confirm'], ['ship']]);
    const due = await seen('to-collect', api.orders.toCollect(kit.storeId));
    expect(due.currency).toBe('SAR');
    expect(due.orders.map((o) => o.id)).toContain(placed.orderId);
    expect(BigInt(due.totalDueMinor)).toBeGreaterThan(0n);
  });

  it('the panel\'s filter words are words the server knows', () => {
    // The panel draws these in its filters (screens/orders.tsx): a word the server refuses would be a 400.
    expect(['pending_confirmation', 'confirmed', 'completed', 'rejected', 'expired', 'cancelled', 'returned'].every((s) => (ORDER_STATUSES as readonly string[]).includes(s))).toBe(true);
  });
});

describe('the mocks', () => {
  it('have the keys the real answers have', async () => {
    const rawOf = (pattern: RegExp): unknown => {
      const entry = kit.log.findLast((e) => e.method === 'GET' && pattern.test(e.url));
      return JSON.parse(entry?.body ?? 'null');
    };
    const id = (await api.orders.list(kit.storeId, { limit: 1 })).items[0]?.id ?? '';
    await api.orders.get(kit.storeId, id);
    expect(keys(detail())).toEqual(keys(rawOf(/\/orders\/[^/?]+$/)));
    await api.orders.sheet(kit.storeId, id);
    expect(keys(sheetOf().order)).toEqual(keys(z.object({ order: z.unknown() }).parse(rawOf(/\/sheet$/)).order));
    await api.orders.list(kit.storeId, { limit: 1 });
    expect(keys(summary())).toEqual(keys(z.object({ items: z.array(z.unknown()) }).parse(rawOf(/\/orders\?limit=1$/)).items[0]));
    await api.zones.list(kit.storeId, { limit: 1 });
    expect(keys(ZONE)).toEqual(keys(z.object({ items: z.array(z.unknown()) }).parse(rawOf(/delivery-zones\?limit=1$/)).items[0]));
    await api.coupons.list(kit.storeId, { limit: 1 });
    expect(keys(COUPON)).toEqual(keys(z.object({ items: z.array(z.unknown()) }).parse(rawOf(/coupons\?limit=1$/)).items[0]));
  });
});
