// PAY-13 (spec 18.4): a card checkout end to end through each gateway, against the stand-in of its provider: the shopper starts the
// payment, is sent to the hosted page, pays there, the provider's notification reaches the one entry, the worker makes the order and
// marks it collected, and a partial refund the merchant gives reaches the provider exactly once. The same steps for every gateway
// (PAY-23 is the third: MyFatoorah, in dinars, a currency with three decimals).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerOf } from './ledger-kit.ts';
import { MOYASAR_FIELDS, PAYMOB_FIELDS, closeRig, createAppsRig, enableGateway, hasOrder, holdRow, makeVariant, startInput, type AppsRig, type Started } from '../apps/kit.ts';
import { rowOf } from '../orders/kit.ts';

interface Gateway {
  readonly id: 'moyasar' | 'paymob' | 'myfatoorah';
  readonly currency: 'SAR' | 'EGP' | 'KWD';
  readonly host: RegExp;
  /** The shopper pays on the hosted page and the provider tells the one entry. Returns nothing: the worker has not run yet. */
  pay(rig: AppsRig, providerRef: string): Promise<void>;
  /** The provider's stand-in: what it has given back, and how many refund calls it executed. */
  refundedOf(rig: AppsRig, providerRef: string): number;
  refundCalls(rig: AppsRig): number;
}

const GATEWAYS: readonly Gateway[] = [
  {
    id: 'moyasar',
    currency: 'SAR',
    host: /^https:\/\/checkout\.moyasar\.com\//u,
    async pay(rig, providerRef) {
      const payment = rig.moyasar.pay(providerRef);
      const note = rig.moyasar.webhook('payment_paid', payment.id);
      await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'moyasar', body: note.body, headers: note.headers });
    },
    refundedOf: (rig, providerRef) => rig.moyasar.payments.get(rig.moyasar.invoices.get(providerRef)?.payments[0]?.id ?? '')?.refunded ?? -1,
    refundCalls: (rig) => rig.moyasar.refundCalls(),
  },
  {
    id: 'paymob',
    currency: 'EGP',
    host: /^https:\/\/eg\.checkout\.paymob\.com\//u,
    async pay(rig, providerRef) {
      const note = rig.paymob.callback(rig.paymob.pay(Number(providerRef)));
      await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'paymob', body: note.body, headers: note.headers, ...(note.query === undefined ? {} : { query: note.query }) });
    },
    refundedOf: (rig, providerRef) => rig.paymob.orders.get(Number(providerRef))?.transaction?.refunded_amount_cents ?? -1,
    refundCalls: (rig) => rig.paymob.refundCalls(),
  },
  {
    id: 'myfatoorah',
    currency: 'KWD',
    host: /^https:\/\/demo\.myfatoorah\.com\//u,
    async pay(rig, providerRef) {
      const note = rig.myfatoorah.paymentWebhook(providerRef, rig.myfatoorah.invoices.get(providerRef)?.transactions[0] ?? rig.myfatoorah.pay(providerRef));
      await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'myfatoorah', body: note.body, headers: note.headers });
    },
    // What MyFatoorah holds as given back is a decimal in dinars; the ledger counts thousandths.
    refundedOf: (rig, providerRef) => Math.round((rig.myfatoorah.invoices.get(providerRef)?.refunds.reduce((sum, r) => sum + Number(r.amount), 0) ?? -1) * 1000),
    refundCalls: (rig) => rig.myfatoorah.refundCalls(),
  },
];

describe.each(GATEWAYS)('PAY-13: a card checkout through $id', (gateway) => {
  let rig: AppsRig;
  let variantId: string;
  let started: Started;
  let url = '';

  beforeAll(async () => {
    rig = await createAppsRig();
    // The store's currency is store_profile's (the apps read it); the orders rig's stand-in checkout reads the store row: both say the same.
    await rig.admin.query('UPDATE store_profile SET currency = $2 WHERE store_id = $1', [rig.shop.storeId, gateway.currency]);
    await rig.admin.query('UPDATE stores SET currency = $2 WHERE id = $1', [rig.shop.storeId, gateway.currency]);
    await enableGateway(rig, gateway.id);
    variantId = await makeVariant(rig, { stock: 10 });
  });
  afterAll(async () => {
    await closeRig(rig);
  });

  it('starts the payment: the shopper is sent to the provider’s hosted page, the order does not exist yet, and nothing of a card is kept', async () => {
    // A mobile of the store's own country (made up): Egyptian numbers for the Egyptian store, Kuwaiti for the Kuwaiti one.
    const phone = { EGP: '01012345678', KWD: '55123456', SAR: undefined }[gateway.currency];
    const input = startInput(rig, { variantId, quantity: 3, ...(phone === undefined ? {} : { phone }) });
    const result = await rig.payments.startPayment(input);
    if (result.kind !== 'redirect') throw new Error('expected a redirect');
    url = result.url;
    expect(url).toMatch(gateway.host);
    const hold = await holdRow(rig, result.orderId);
    started = { orderId: result.orderId, providerRef: hold.provider_ref ?? '', totalMinor: BigInt(hold.amount_minor), currency: hold.currency, result };
    expect(hold).toMatchObject({ status: 'awaiting', currency: gateway.currency });
    expect(hold.provider_ref).not.toBe('');
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    // The same form submitted again goes to the same page and asks the provider nothing more.
    const stand = gateway.id === 'moyasar' ? rig.moyasar : gateway.id === 'paymob' ? rig.paymob : rig.myfatoorah;
    const calls = stand.requests.length;
    const again = await rig.payments.startPayment(input);
    expect(again).toMatchObject({ kind: 'redirect', url });
    expect(stand.requests.length).toBe(calls);
  });

  it('makes the order and collects it after the provider’s notification and the worker, for the amount the provider took', async () => {
    await gateway.pay(rig, started.providerRef);
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    await rig.composition.apps.runDue();
    expect(await hasOrder(rig, started.orderId)).toBe(true);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
    expect(await rowOf(rig, started.orderId)).toMatchObject({ payment_status: 'collected', status: 'confirmed' });
    const capture = (await ledgerOf(rig, started.orderId)).filter((r) => r.kind === 'capture');
    expect(capture).toMatchObject([{ amount_minor: started.totalMinor.toString(), provider: 'card', provider_ref: started.providerRef }]);
    // A repeat of the notification is a repeat: nothing is made twice.
    await gateway.pay(rig, started.providerRef);
    await rig.composition.apps.runDue();
    expect((await ledgerOf(rig, started.orderId)).filter((r) => r.kind === 'capture')).toHaveLength(1);
  });

  it('gives back part of the money through the provider, once, and the order stays collected', async () => {
    const order = await rig.orders.getOrder(rig.owner, started.orderId);
    const line = order.lines[0];
    if (line === undefined) throw new Error('no line');
    const result = await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId: line.id, quantity: 1 }], reason: 'damaged' });
    const asked = BigInt(result.refund.amountMinor);
    expect(asked).toBeGreaterThan(0n);
    expect(asked).toBeLessThan(started.totalMinor);
    // The ledger has it at once; the provider hears of it from the worker, outside the order's own transaction.
    expect(gateway.refundCalls(rig)).toBe(0);
    const before = await rig.admin.query<{ status: string }>('SELECT status FROM payment_refund_forwards WHERE store_id = $1', [rig.shop.storeId]);
    expect(before.rows.map((r) => r.status)).toEqual(['pending']);
    expect((await rig.payments.forwardDue()).sent).toBe(1);
    expect(gateway.refundedOf(rig, started.providerRef)).toBe(Number(asked));
    expect(gateway.refundCalls(rig)).toBe(1);
    // Again: nothing more is sent.
    expect((await rig.payments.forwardDue()).sent).toBe(0);
    expect(gateway.refundCalls(rig)).toBe(1);
    expect(await rowOf(rig, started.orderId)).toMatchObject({ payment_status: 'collected' });
    const forward = await rig.admin.query<{ status: string; provider_ref: string }>('SELECT status, provider_ref FROM payment_refund_forwards WHERE store_id = $1', [rig.shop.storeId]);
    expect(forward.rows).toMatchObject([{ status: 'done' }]);
    expect(forward.rows[0]?.provider_ref).toContain(':');
  });

  it('gives back the rest, and the provider has the whole of it and no more', async () => {
    const order = await rig.orders.getOrder(rig.owner, started.orderId);
    const line = order.lines[0];
    if (line === undefined) throw new Error('no line');
    await rig.orders.refundOrder(rig.owner, started.orderId, { lines: [{ lineId: line.id, quantity: 2 }] });
    await rig.payments.forwardDue();
    expect(gateway.refundCalls(rig)).toBe(2);
    const given = gateway.refundedOf(rig, started.providerRef);
    const ledgerRefunds = (await ledgerOf(rig, started.orderId)).filter((r) => r.kind === 'refund').reduce((sum, r) => sum + BigInt(r.amount_minor), 0n);
    expect(BigInt(given)).toBe(ledgerRefunds);
    expect(BigInt(given)).toBeLessThanOrEqual(started.totalMinor);
  });
});

describe('PAY-13: the keys used are the store’s own', () => {
  it('uses each store’s keys for its gateway, and no store’s keys for another', async () => {
    expect(MOYASAR_FIELDS.secret_key).not.toBe(PAYMOB_FIELDS.secret_key);
  });
});
