// What each sales call of the typed client puts on the wire (spec 10.3, 10.5): the path, the method, the body, and
// that an answer is read through its schema. Orders live under /sales; coupons, zones and the checkout settings
// sit beside the catalog.
import { describe, expect, it } from 'vitest';
import { createApi } from '../../apps/panel/src/api/api.ts';
import { createHttp } from '../../apps/panel/src/api/http.ts';
import { fetchDouble } from './fetch-double.ts';
import { BLOCKED, COUPON, HISTORY, ORDER_SETTINGS, ZONE, detail, sheetOf, summary } from './sales-fixtures.ts';

const S = '0193b1de-aaaa-7bbb-8ccc-0123456789ab';
const SALES = `/v1/stores/${S}/sales`;

function setup() {
  const double = fetchDouble();
  const api = createApi(createHttp({ fetch: double.fetch, token: () => 'tok', language: () => 'ar' }));
  return { double, api };
}

describe('order reads', () => {
  it('lists with the filters the server knows, as a page after a cursor', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [summary()], next: 'cursor-3', limit: 50 });
    const page = await api.orders.list(S, { status: 'confirmed', paymentStatus: 'pending', overdue: true, phone: '0500000001', name: 'سارة', after: 'cursor-2', limit: 50 });
    expect(double.sent[0]).toMatchObject({ method: 'GET', url: `${SALES}/orders?status=confirmed&paymentStatus=pending&phone=0500000001&overdue=true&name=${encodeURIComponent('سارة')}&limit=50&after=cursor-2` });
    expect(page).toMatchObject({ next: 'cursor-3', limit: 50 });
    expect(page.items[0]?.customerName).toBe('سارة العلي');
  });

  it('asks for the cash to collect, one order with what it may do, its history, its sheet and its WhatsApp link', async () => {
    const { double, api } = setup();
    double.answer(200, { currency: 'SAR', totalDueMinor: '15000', orders: [{ id: 'o1', number: 1001, customerName: 'سارة', phone: '+966500000001', dueMinor: '15000', currency: 'SAR' }] });
    double.answer(200, detail());
    double.answer(200, HISTORY);
    double.answer(200, sheetOf());
    double.answer(200, { url: 'https://wa.me/966500000001?text=hi', message: 'hi' });
    const due = await api.orders.toCollect(S);
    const order = await api.orders.get(S, 'o1');
    const history = await api.orders.history(S, 'o1');
    const sheet = await api.orders.sheet(S, 'o1');
    const link = await api.orders.whatsapp(S, 'o1', 'confirm');
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET ${SALES}/orders/to-collect`,
      `GET ${SALES}/orders/o1`,
      `GET ${SALES}/orders/o1/history`,
      `GET ${SALES}/orders/o1/sheet`,
      `GET ${SALES}/orders/o1/whatsapp?kind=confirm`,
    ]);
    expect(due.totalDueMinor).toBe('15000');
    expect(order.allowedActions).toEqual(['prepare', 'ship', 'cancel']);
    expect(history).toHaveLength(2);
    expect(sheet.notAnInvoice.ar).toBe('ليست فاتورة ضريبية');
    expect(link.url).toContain('wa.me');
  });

  it('refuses an answer that is not the shape it was promised', async () => {
    const { double, api } = setup();
    double.answer(200, { items: 'no' });
    await expect(api.orders.list(S, {})).rejects.toMatchObject({ code: 'bad_response' });
  });
});

describe('order actions', () => {
  it('posts each action to its own path with only the body it was given, the two corrections and the return under the server’s names', async () => {
    const { double, api } = setup();
    for (let i = 0; i < 6; i += 1) double.answer(200, detail());
    await api.orders.perform(S, 'o1', 'confirm', {});
    await api.orders.perform(S, 'o1', 'cancel', { refundedToCustomer: true, reason: 'طلب العميل' });
    await api.orders.perform(S, 'o1', 'back', { refundedToCustomer: true });
    await api.orders.perform(S, 'o1', 'fix_uncollect', { reason: 'خطأ في التحصيل' });
    await api.orders.perform(S, 'o1', 'fix_undeliver', { reason: 'لم يصل' });
    await api.orders.perform(S, 'o1', 'return_after', { refundedToCustomer: true, restock: true });
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `POST ${SALES}/orders/o1/confirm`,
      `POST ${SALES}/orders/o1/cancel`,
      `POST ${SALES}/orders/o1/return-to-merchant`,
      `POST ${SALES}/orders/o1/uncollect`,
      `POST ${SALES}/orders/o1/undeliver`,
      `POST ${SALES}/orders/o1/return`,
    ]);
    expect(double.sent[1]?.body).toEqual({ refundedToCustomer: true, reason: 'طلب العميل' });
    expect(double.sent[5]?.body).toEqual({ refundedToCustomer: true, restock: true });
  });

  it('encodes an order id from the address bar', async () => {
    const { double, api } = setup();
    double.answer(200, detail());
    await api.orders.get(S, 'a/b');
    expect(double.sent[0]?.url).toBe(`${SALES}/orders/a%2Fb`);
  });
});

describe('order settings and the block list', () => {
  it('reads and saves the settings, lists, adds and removes a blocked number', async () => {
    const { double, api } = setup();
    double.answer(200, ORDER_SETTINGS);
    double.answer(200, ORDER_SETTINGS);
    double.answer(200, [BLOCKED]);
    double.answer(201, BLOCKED);
    double.answer(204);
    await api.orders.settings(S);
    await api.orders.saveSettings(S, { confirmTimeoutHours: 48, whatsappButton: true, whatsappNumber: '0500000001' });
    await api.orders.blocked(S);
    await api.orders.block(S, { phone: '0500000009', reason: 'مرتجعات' });
    await api.orders.unblock(S, 'b1');
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET ${SALES}/settings`,
      `PUT ${SALES}/settings`,
      `GET ${SALES}/blocklist`,
      `POST ${SALES}/blocklist`,
      `DELETE ${SALES}/blocklist/b1`,
    ]);
    expect(double.sent[1]?.body).toEqual({ confirmTimeoutHours: 48, whatsappButton: true, whatsappNumber: '0500000001' });
    expect(double.sent[3]?.body).toEqual({ phone: '0500000009', reason: 'مرتجعات' });
  });
});

describe('checkout settings calls', () => {
  it('manages coupons by cursor', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [COUPON], next: 'c1' });
    double.answer(201, COUPON);
    double.answer(200, COUPON);
    double.answer(204);
    const page = await api.coupons.list(S, { limit: 20, cursor: 'c0' });
    await api.coupons.create(S, { code: 'WELCOME10', kind: 'percent', percent: '10', amountMinor: null, maxUses: 100, expiresAt: null });
    await api.coupons.update(S, 'c1', { code: 'WELCOME10', kind: 'fixed', percent: null, amountMinor: '500', maxUses: null, expiresAt: null });
    await api.coupons.remove(S, 'c1');
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /v1/stores/${S}/coupons?limit=20&cursor=c0`,
      `POST /v1/stores/${S}/coupons`,
      `PUT /v1/stores/${S}/coupons/c1`,
      `DELETE /v1/stores/${S}/coupons/c1`,
    ]);
    expect(page).toMatchObject({ next: 'c1' });
  });

  it('manages delivery zones and the cash-on-delivery fee with the number of active zones', async () => {
    const { double, api } = setup();
    double.answer(200, { items: [ZONE] });
    double.answer(201, ZONE);
    double.answer(200, ZONE);
    double.answer(204);
    double.answer(200, { codFeeEnabled: true, codFeeMinor: '1000', activeZones: 0 });
    double.answer(200, { codFeeEnabled: false, codFeeMinor: '0', activeZones: 1 });
    const zones = await api.zones.list(S, {});
    await api.zones.create(S, { nameAr: 'جدة', feeMinor: '1500', freeThresholdMinor: null, active: true });
    await api.zones.update(S, 'z1', { nameEn: 'Jeddah', feeMinor: '1500', freeThresholdMinor: '30000', active: false });
    await api.zones.remove(S, 'z1');
    const cod = await api.checkout.get(S);
    await api.checkout.save(S, { codFeeEnabled: false, codFeeMinor: '0' });
    expect(double.sent.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET /v1/stores/${S}/delivery-zones`,
      `POST /v1/stores/${S}/delivery-zones`,
      `PUT /v1/stores/${S}/delivery-zones/z1`,
      `DELETE /v1/stores/${S}/delivery-zones/z1`,
      `GET /v1/stores/${S}/checkout-settings`,
      `PUT /v1/stores/${S}/checkout-settings`,
    ]);
    expect(zones.items[0]?.feeMinor).toBe('1500');
    expect(cod.activeZones).toBe(0);
  });
});
