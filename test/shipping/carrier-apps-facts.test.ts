// CAR-11: what each carrier reports reaches the parcel as a fact, through the real framework: a notification is read by the carrier
// app, kept once, applied by the orders module by the parcel's own table. A forged one moves nothing, a repeated one moves it once,
// and a late one never moves a parcel backwards.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import type { TrackingFact, TrackingNotification } from '../../src/modules/orders/index.ts';
import { createCarrierRig, type CarrierRig } from './stubs/carrier-rig.ts';

interface Case {
  readonly app: 'bosta' | 'oto';
  readonly currency: CurrencyCode;
  readonly say: (rig: CarrierRig, waybill: string, fact: TrackingFact) => TrackingNotification;
  readonly forge: (n: TrackingNotification) => TrackingNotification;
  readonly enable: (rig: CarrierRig) => Promise<void>;
}

const CASES: readonly Case[] = [
  { app: 'bosta', currency: 'EGP', say: (r, w, f) => r.bosta.say(w, f), forge: (n) => ({ ...n, headers: {} }), enable: (r) => r.enableBosta() },
  { app: 'oto', currency: 'SAR', say: (r, w, f) => r.oto.say(w, f), forge: (n) => ({ ...n, body: Buffer.from(Buffer.from(n.body).toString().replace(/"signature":"[^"]*"/u, '"signature":"forged"')) }), enable: (r) => r.enableOto() },
];

describe.each(CASES)('CAR-11: facts from $app', (c) => {
  let t: CarrierRig;
  beforeAll(async () => {
    t = await createCarrierRig(c.currency);
    await c.enable(t);
  });
  afterAll(async () => {
    await t.close();
  });

  async function parcel() {
    const v = await t.variant({ priceMinor: 2000n });
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod', ...(c.currency === 'EGP' ? { phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` } : {}) });
    await t.confirm(placed.orderId);
    const shipmentId = (await t.carrierOrders.getOrder(t.staff, placed.orderId)).shipments[0]?.id ?? '';
    const made = await t.carrierOrders.createWaybill(t.staff, placed.orderId, shipmentId, c.app);
    return { orderId: placed.orderId, shipmentId, waybill: made.shipments[0]?.waybill ?? '' };
  }
  const state = async (orderId: string) => (await t.carrierOrders.getOrder(t.staff, orderId)).shipments[0];
  const deliver = async (n: TrackingNotification): Promise<void> => {
    await t.composition.apps.receive({ storeId: t.shop.storeId, appId: c.app, body: n.body, headers: n.headers, ...(n.query === undefined ? {} : { query: n.query }) });
    await t.composition.apps.runDue();
  };
  const tell = (p: { waybill: string }, fact: TrackingFact): Promise<void> => deliver(c.say(t, p.waybill, fact));

  it('moves the parcel along its table as the carrier reports, and the order follows', async () => {
    const p = await parcel();
    await tell(p, 'picked_up');
    expect((await state(p.orderId))?.status).not.toBe('unfulfilled');
    await tell(p, 'out_for_delivery');
    expect((await state(p.orderId))?.status).toBe('out_for_delivery');
    await tell(p, 'delivered');
    expect((await state(p.orderId))?.status).toBe('delivered');
    expect((await t.carrierOrders.getOrder(t.staff, p.orderId)).fulfilmentStatus).toBe('delivered');
  });

  it('never moves a parcel backwards: a late word changes nothing', async () => {
    const p = await parcel();
    await tell(p, 'out_for_delivery');
    await tell(p, 'delivered');
    await tell(p, 'picked_up');
    await tell(p, 'out_for_delivery');
    expect((await state(p.orderId))?.status).toBe('delivered');
  });

  it('applies a repeated notification once', async () => {
    const p = await parcel();
    const n = c.say(t, p.waybill, 'out_for_delivery');
    await deliver(n);
    await deliver(n);
    const rows = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM app_inbound WHERE store_id = $1 AND app_id = $2', [t.shop.storeId, c.app]);
    const before = Number(rows[0]?.n);
    await deliver(n);
    const after = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM app_inbound WHERE store_id = $1 AND app_id = $2', [t.shop.storeId, c.app]);
    expect(Number(after[0]?.n)).toBe(before);
    expect((await state(p.orderId))?.status).toBe('out_for_delivery');
  });

  it('refuses a forged notification and moves nothing', async () => {
    const p = await parcel();
    const real = c.say(t, p.waybill, 'delivered');
    const forged = c.forge(real);
    // The sender may be told no or may be told nothing; either way nothing is kept and nothing moves.
    await deliver(forged).catch(() => undefined);
    const kept = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM app_inbound WHERE store_id = $1 AND app_id = $2 AND payload->>\'waybill\' = $3', [t.shop.storeId, c.app, p.waybill]);
    expect(kept[0]?.n).toBe('0');
    expect((await state(p.orderId))?.status).toBe('unfulfilled');
  });

  it('does not touch a parcel of another waybill', async () => {
    const a = await parcel();
    const b = await parcel();
    await tell(a, 'out_for_delivery');
    expect((await state(b.orderId))?.status).toBe('unfulfilled');
  });
});

describe('CAR-11: facts from aramex (asked, not told)', () => {
  let t: CarrierRig;
  beforeAll(async () => {
    t = await createCarrierRig();
    await t.enableAramex();
  });
  afterAll(async () => {
    await t.close();
  });

  it('are read when the merchant refreshes, applied by the parcel\'s table, and an old update never moves it back', async () => {
    const v = await t.variant({ priceMinor: 2000n });
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod' });
    await t.confirm(placed.orderId);
    const shipmentId = (await t.carrierOrders.getOrder(t.staff, placed.orderId)).shipments[0]?.id ?? '';
    const made = await t.carrierOrders.createWaybill(t.staff, placed.orderId, shipmentId, 'aramex');
    const waybill = made.shipments[0]?.waybill ?? '';
    t.aramex.update(waybill, t.aramex.codeOf('out_for_delivery'));
    expect((await t.carrierOrders.refreshTracking(t.staff, placed.orderId, shipmentId)).shipments[0]?.status).toBe('out_for_delivery');
    t.aramex.update(waybill, t.aramex.codeOf('delivered'));
    expect((await t.carrierOrders.refreshTracking(t.staff, placed.orderId, shipmentId)).shipments[0]?.status).toBe('delivered');
    t.aramex.update(waybill, t.aramex.codeOf('picked_up'));
    expect((await t.carrierOrders.refreshTracking(t.staff, placed.orderId, shipmentId)).shipments[0]?.status).toBe('delivered');
  });
});
