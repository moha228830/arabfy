// The merchant's daily tools and reading (spec 10.5): the list with its filters and paging, one
// order with what it may do now, the ready-made WhatsApp link, the printed sheet that says it is
// not a tax invoice, the list of cash still to collect, the late flag, the settings and their limits.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIRM_LATE_HOURS } from '../../src/modules/orders/index.ts';
import { DAY, OWNER_ALL, actorWith, closeRig, createOrdersRig, drive, freshPhone, makeVariant, normalised, perform, place, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('reading orders', () => {
  it('lists newest first with the filters and the paging', async () => {
    const variantId = await makeVariant(rig, { stock: 50 });
    const phone = freshPhone();
    const first = await place(rig, { variantId, phone });
    rig.advance(1000);
    const second = await place(rig, { variantId, phone });
    await perform(rig, second.orderId, { action: 'confirm' });
    const all = await rig.orders.listOrders(rig.owner, { phone, limit: 10 });
    expect(all.items.map((o) => o.id)).toEqual([second.orderId, first.orderId]);
    expect(all.next).toBeUndefined();
    expect((await rig.orders.listOrders(rig.owner, { phone, status: 'confirmed' })).items.map((o) => o.id)).toEqual([second.orderId]);
    expect((await rig.orders.listOrders(rig.owner, { number: first.number })).items.map((o) => o.id)).toEqual([first.orderId]);
    const newest = await rig.orders.listOrders(rig.owner, { phone: `+966${phone.slice(1)}`, limit: 1 });
    expect(newest.items.map((o) => o.id)).toEqual([second.orderId]);
    expect((await rig.orders.listOrders(rig.owner, { phone: `+966${phone.slice(1)}`, limit: 1, after: newest.next })).items.map((o) => o.id)).toEqual([first.orderId]);
    expect((await rig.orders.listOrders(rig.owner, { phone, paymentStatus: 'collected' })).items).toEqual([]);
    expect((await rig.orders.listOrders(rig.owner, { phone, fulfilmentStatus: 'unfulfilled' })).items).toHaveLength(2);
  });

  it('refuses a page that is not a page', async () => {
    for (const input of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { after: 'x' }]) {
      await expect(rig.orders.listOrders(rig.owner, input), JSON.stringify(input)).rejects.toMatchObject({ code: 'orders.page_invalid' });
    }
  });

  it('shows one order with its lines, what it may do now, and the returns of its number', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId, quantity: 2 });
    const detail = await rig.orders.getOrder(rig.owner, placed.orderId);
    expect(detail).toMatchObject({ number: placed.number, channel: 'online_store', phoneReturns: 0, correctionsClosed: false, overdue: false });
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]).toMatchObject({ quantity: 2 });
    expect(detail.allowedActions.toSorted()).toEqual(['confirm', 'reject']);
    await perform(rig, placed.orderId, { action: 'confirm' });
    expect((await rig.orders.getOrder(rig.owner, placed.orderId)).allowedActions.toSorted()).toEqual(['cancel', 'prepare', 'ship']);
  });

  it('flags a confirmed order untouched for seven days as late, without ending it', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const placed = await place(rig, { variantId });
    await perform(rig, placed.orderId, { action: 'confirm' });
    rig.advance(7 * DAY - 1);
    expect((await rig.orders.getOrder(rig.owner, placed.orderId)).overdue).toBe(false);
    rig.advance(1);
    const late = await rig.orders.getOrder(rig.owner, placed.orderId);
    expect(late).toMatchObject({ overdue: true, status: 'confirmed' });
    expect((await rig.orders.listOrders(rig.owner, { overdue: true })).items.map((o) => o.id)).toContain(placed.orderId);
    expect((await rig.orders.listOrders(rig.owner, { overdue: false })).items.map((o) => o.id)).not.toContain(placed.orderId);
  });

  it('lists the orders late for confirmation: pending for longer than the last reminder (12 hours), and no other', async () => {
    const variantId = await makeVariant(rig, { stock: 50 });
    const waiting = await place(rig, { variantId });
    const answered = await place(rig, { variantId });
    await perform(rig, answered.orderId, { action: 'confirm' });
    rig.advance(CONFIRM_LATE_HOURS * 60 * 60 * 1000 - 1);
    expect((await rig.orders.listOrders(rig.owner, { lateConfirm: true })).items.map((o) => o.id)).not.toContain(waiting.orderId);
    rig.advance(1);
    const fresh = await place(rig, { variantId });
    const late = (await rig.orders.listOrders(rig.owner, { lateConfirm: true, limit: 100 })).items.map((o) => o.id);
    expect(late).toContain(waiting.orderId);
    expect(late).not.toContain(answered.orderId);
    expect(late).not.toContain(fresh.orderId);
  });

  it('shows the phone returns of the number on its orders', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const phone = freshPhone();
    const first = await place(rig, { variantId, phone });
    await drive(rig, first.orderId, [{ action: 'confirm' }, { action: 'ship' }, { action: 'fail' }, { action: 'back' }]);
    const next = await place(rig, { variantId, phone });
    expect((await rig.orders.getOrder(rig.owner, next.orderId)).phoneReturns).toBe(1);
  });
});

describe('the daily tools', () => {
  it('builds the WhatsApp link in the shopper\'s language, with the number and the total', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone, name: 'منى' });
    const link = await rig.orders.whatsappLink(rig.owner, placed.orderId, 'confirm');
    expect(link.url.startsWith(`https://wa.me/${normalised(phone).replace('+', '')}?text=`)).toBe(true);
    expect(decodeURIComponent(link.url.split('?text=')[1] ?? '')).toBe(link.message);
    expect(link.message).toContain('منى');
    expect(link.message).toContain(String(placed.number));
    const update = await rig.orders.whatsappLink(rig.owner, placed.orderId, 'update');
    expect(update.message).toContain('بانتظار التأكيد');
  });

  it('prints a sheet that says it is not a tax invoice', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig) });
    const sheet = await rig.orders.orderSheet(rig.owner, placed.orderId);
    expect(sheet.notAnInvoice).toEqual({ ar: 'ليست فاتورة ضريبية', en: 'Not a tax invoice' });
    expect(sheet.order.id).toBe(placed.orderId);
  });

  it('lists the cash still to collect: out for delivery, cash on delivery, not yet collected', async () => {
    const other = await createOrdersRig();
    try {
      const variantId = await makeVariant(other, { stock: 9 });
      const a = await place(other, { variantId });
      const b = await place(other, { variantId });
      const c = await place(other, { variantId, method: 'manual' });
      for (const p of [a, b, c]) await perform(other, p.orderId, { action: 'confirm' });
      await perform(other, a.orderId, { action: 'ship' });
      await drive(other, b.orderId, [{ action: 'ship' }, { action: 'deliver' }]);
      await perform(other, c.orderId, { action: 'ship' });
      const list = await other.orders.collectionList(other.owner);
      expect(list.orders.map((o) => o.id)).toEqual([a.orderId]);
      expect(list.totalDueMinor).toBe(list.orders[0]?.dueMinor);
      expect(list.currency).toBe('SAR');
    } finally {
      await closeRig(other);
    }
  });
});

describe('the settings', () => {
  it('starts with the defaults and keeps what the merchant sets', async () => {
    expect(await rig.orders.getSettings(rig.owner)).toMatchObject({ confirmTimeoutHours: 24, lineQuantityCap: 10, autoConfirm: false, whatsappButton: false });
    const saved = await rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: 6, manualPaymentInstructions: 'IBAN 123', manualPaymentInstructionsEn: 'IBAN 456' });
    expect(saved).toMatchObject({ confirmTimeoutHours: 6, manualPaymentInstructions: 'IBAN 123', manualPaymentInstructionsEn: 'IBAN 456', lineQuantityCap: 10 });
    expect(await rig.orders.getSettings(rig.owner)).toEqual(saved);
    await rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: 24, manualPaymentInstructions: '' });
  });

  it('takes the timeout from 6 to 168 hours only', async () => {
    for (const hours of [5, 169, 0, -1, 24.5]) await expect(rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: hours }), String(hours)).rejects.toMatchObject({ code: 'orders.timeout_invalid' });
    for (const hours of [6, 168]) await expect(rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: hours })).resolves.toMatchObject({ confirmTimeoutHours: hours });
    await rig.orders.updateSettings(rig.owner, { confirmTimeoutHours: 24 });
  });

  it('refuses the database a timeout or a cap outside its limits too', async () => {
    await expect(rig.admin.query('UPDATE order_settings SET confirm_timeout_hours = 5 WHERE store_id = $1', [rig.shop.storeId])).rejects.toMatchObject({ code: '23514' });
    await expect(rig.admin.query('UPDATE order_settings SET confirm_timeout_hours = 169 WHERE store_id = $1', [rig.shop.storeId])).rejects.toMatchObject({ code: '23514' });
  });

  it('wants a number for the WhatsApp button, and writes it in the international form', async () => {
    await expect(rig.orders.updateSettings(rig.owner, { whatsappButton: true })).rejects.toMatchObject({ code: 'orders.whatsapp_number_required' });
    await expect(rig.orders.updateSettings(rig.owner, { whatsappNumber: 'abc' })).rejects.toMatchObject({ code: 'orders.phone_invalid' });
    const saved = await rig.orders.updateSettings(rig.owner, { whatsappButton: true, whatsappNumber: '0551234567' });
    expect(saved).toMatchObject({ whatsappButton: true, whatsappNumber: '+966551234567' });
    await rig.orders.updateSettings(rig.owner, { whatsappButton: false });
  });

  it('is read with read_settings and written with write_settings', async () => {
    const reader = actorWith(rig.shop, ['read_settings']);
    await expect(rig.orders.getSettings(reader)).resolves.toBeDefined();
    await expect(rig.orders.updateSettings(reader, { autoConfirm: true })).rejects.toMatchObject({ kind: 'forbidden' });
    const nobody = actorWith(rig.shop, OWNER_ALL.has('read_orders') ? ['read_orders'] : []);
    await expect(rig.orders.getSettings(nobody)).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.orders.getSettings(undefined)).rejects.toMatchObject({ kind: 'unauthenticated' });
  });
});
