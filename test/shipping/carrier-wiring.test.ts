// CAR-1: the carrier apps are the only carriers there are. The catalogue holds Bosta, Aramex and OTO and nothing else; a store with
// no carrier app ships by hand as before; a store with one enabled gets a real waybill through the real framework; a carrier's own
// failure reaches the merchant as one plain refusal that carries nothing the carrier said.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHIPPING_APPS } from '../../src/apps/catalogue.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { refusal } from '../apps/kit.ts';
import { createCarrierRig, OTO_FIELDS, type CarrierRig } from './stubs/carrier-rig.ts';

let t: CarrierRig;
beforeAll(async () => {
  t = await createCarrierRig();
});
afterAll(async () => {
  await t.close();
});

async function confirmedParcel() {
  const v = await t.variant({ priceMinor: 2000n });
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod' });
  await t.confirm(placed.orderId);
  const detail = await t.carrierOrders.getOrder(t.staff, placed.orderId);
  return { orderId: placed.orderId, shipmentId: detail.shipments[0]?.id ?? '' };
}

describe('CAR-1: which carriers there are', () => {
  it('has Bosta, Aramex and OTO in the catalogue and no stand-in carrier', () => {
    expect(SHIPPING_APPS.map((a) => a.manifest.id).toSorted()).toEqual(['aramex', 'bosta', 'oto']);
    expect(SHIPPING_APPS.every((a) => a.manifest.kind === 'shipping')).toBe(true);
  });

  it('lists to a store only the carriers that serve its currency (a Riyadh shop sees Aramex and OTO, not Bosta)', async () => {
    const { apps } = await t.composition.apps.list(t.staff);
    expect(apps.filter((a) => a.kind === 'shipping').map((a) => a.id)).toEqual(['aramex', 'oto']);
  });

  it('refuses a waybill of a carrier the store has not installed, and a store with none still ships by hand', async () => {
    const p = await confirmedParcel();
    expect(await refusal(t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'oto'))).toBe('orders.carrier_unavailable');
    expect(await refusal(t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'fake_carrier'))).toBe('orders.carrier_unavailable');
    await t.carrierOrders.perform(t.staff, p.orderId, { action: 'ship' });
    const detail = await t.carrierOrders.getOrder(t.staff, p.orderId);
    expect(detail.shipments[0]).toMatchObject({ carrierApp: '', waybill: '' });
  });
});

describe('CAR-1: a waybill through an enabled carrier', () => {
  it('keeps the waybill, tracking number and label of OTO on the parcel and refuses a second', async () => {
    await t.enableOto();
    const p = await confirmedParcel();
    const made = await t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'oto');
    expect(made.shipments[0]).toMatchObject({ carrierApp: 'oto', waybill: p.shipmentId });
    expect(made.shipments[0]?.courier.trackingNumber).toMatch(/^OTO/u);
    expect(made.shipments[0]?.labelUrl).toMatch(/^https:\/\//u);
    expect(await refusal(t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'oto'))).toBe('orders.waybill_exists');
    expect(t.oto.orders.size).toBe(1);
  });

  it('keeps a pending waybill when OTO has not made the shipment yet, and completes it when the merchant refreshes', async () => {
    const p = await confirmedParcel();
    t.oto.setPrintDelay(100);
    const made = await t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'oto');
    expect(made.shipments[0]).toMatchObject({ waybill: p.shipmentId, labelUrl: '' });
    expect(made.shipments[0]?.courier.trackingNumber).toBe('');
    t.oto.setPrintDelay(0);
    const after = await t.carrierOrders.refreshTracking(t.staff, p.orderId, p.shipmentId);
    expect(after.shipments[0]?.courier.trackingNumber).toMatch(/^OTO/u);
    expect(after.shipments[0]?.labelUrl).toMatch(/^https:\/\//u);
  });

  it('answers a carrier that refuses its keys with one plain code and nothing the carrier said', async () => {
    const p = await confirmedParcel();
    await t.composition.apps.configure(t.staff, 'oto', { ...OTO_FIELDS(t.oto), refresh_token: 'a-refresh-token-oto-never-issued' });
    let message = '';
    let code = '';
    try {
      await t.carrierOrders.createWaybill(t.staff, p.orderId, p.shipmentId, 'oto');
    } catch (error) {
      code = isAppError(error) ? error.code : '';
      message = JSON.stringify(error, Object.getOwnPropertyNames(error));
    }
    expect(code).toBe('orders.carrier_failed');
    expect(message).not.toContain('a-refresh-token-oto-never-issued');
    expect(message).not.toContain(t.oto.refreshToken);
    await t.composition.apps.configure(t.staff, 'oto', OTO_FIELDS(t.oto));
  });
});
