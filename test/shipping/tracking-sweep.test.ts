// CAR-10: a carrier that sends no notifications (Aramex) is asked on a timer about the parcels it holds. The sweep asks a parcel once
// in the wait even when two sweeps run at once, applies what the carrier says by the parcel's table, stops when the parcel is done
// or old, and leaves carriers that tell us alone.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCarrierRig, type CarrierRig } from './stubs/carrier-rig.ts';

let t: CarrierRig;
beforeAll(async () => {
  t = await createCarrierRig();
  await t.enableAramex();
  await t.enableOto();
});
afterAll(async () => {
  await t.close();
});

const WAIT = 5 * 60_000;
const DAY = 24 * 3_600_000;
const OPTIONS = { apps: ['aramex'], everyMs: WAIT } as const;
const asks = (): number => t.aramex.requests.filter((r) => r.path.includes('TrackShipments')).length;

async function aramexParcel(app: 'aramex' | 'oto' = 'aramex') {
  const v = await t.variant({ priceMinor: 2000n });
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod' });
  await t.confirm(placed.orderId);
  const shipmentId = (await t.carrierOrders.getOrder(t.staff, placed.orderId)).shipments[0]?.id ?? '';
  const made = await t.carrierOrders.createWaybill(t.staff, placed.orderId, shipmentId, app);
  return { orderId: placed.orderId, shipmentId, waybill: made.shipments[0]?.waybill ?? '' };
}
const status = async (orderId: string): Promise<string | undefined> => (await t.carrierOrders.getOrder(t.staff, orderId)).shipments[0]?.status;
/** Makes everything the earlier tests left open too old to be asked about, so each test counts only its own asks. */
async function quiet(): Promise<void> {
  await t.sql("UPDATE shipments SET carrier_waybill_at = created_at - interval '90 days' WHERE waybill <> ''");
  t.rig.clock.advance(WAIT + 1000);
}

describe('CAR-10: the tracking sweep', () => {
  it('asks the carrier about an open parcel and applies what it says, by the parcel\'s own table', async () => {
    const p = await aramexParcel();
    expect(await status(p.orderId)).toBe('unfulfilled');
    t.aramex.update(p.waybill, t.aramex.codeOf('picked_up'));
    const done = await t.carrierOrders.sweepTracking(OPTIONS);
    expect(done.asked).toBeGreaterThanOrEqual(1);
    expect(await status(p.orderId)).not.toBe('unfulfilled');
  });

  it('asks a parcel once in the wait, and again after it', async () => {
    await quiet();
    const p = await aramexParcel();
    const before = asks();
    expect((await t.carrierOrders.sweepTracking(OPTIONS)).asked).toBe(1);
    expect((await t.carrierOrders.sweepTracking(OPTIONS)).asked).toBe(0);
    expect(asks() - before).toBe(1);
    t.rig.clock.advance(WAIT + 1000);
    expect((await t.carrierOrders.sweepTracking(OPTIONS)).asked).toBe(1);
    expect(p.waybill).not.toBe('');
  });

  it('asks once when two sweeps run at the same time (two workers)', async () => {
    await quiet();
    await aramexParcel();
    const before = asks();
    const [a, b] = await Promise.all([t.carrierOrders.sweepTracking(OPTIONS), t.carrierOrders.sweepTracking(OPTIONS)]);
    expect(a.asked + b.asked).toBe(1);
    expect(asks() - before).toBe(1);
  });

  it('stops asking about a parcel once it is delivered', async () => {
    await quiet();
    const p = await aramexParcel();
    t.aramex.update(p.waybill, t.aramex.codeOf('picked_up'));
    t.aramex.update(p.waybill, t.aramex.codeOf('out_for_delivery'));
    t.aramex.update(p.waybill, t.aramex.codeOf('delivered'));
    await t.carrierOrders.sweepTracking(OPTIONS);
    expect(await status(p.orderId)).toBe('delivered');
    t.rig.clock.advance(WAIT + 1000);
    const before = t.aramex.requests.length;
    await t.carrierOrders.sweepTracking(OPTIONS);
    const rows = await t.sql<{ n: string }>("SELECT count(*)::text AS n FROM shipments WHERE id = $1 AND status = 'delivered'", [p.shipmentId]);
    expect(rows[0]?.n).toBe('1');
    // Only open parcels of other tests may be asked about; this one is not.
    expect(t.aramex.requests.slice(before).some((r) => JSON.stringify(r.json).includes(p.waybill))).toBe(false);
  });

  it('stops asking about a parcel 30 days after its waybill', async () => {
    await quiet();
    const p = await aramexParcel();
    t.rig.clock.advance(30 * DAY + 1000);
    const before = t.aramex.requests.length;
    await t.carrierOrders.sweepTracking(OPTIONS);
    expect(t.aramex.requests.slice(before).some((r) => JSON.stringify(r.json).includes(p.waybill))).toBe(false);
  });

  it('leaves the parcels of a carrier that tells us alone, and takes at most a few of a store at a time', async () => {
    await quiet();
    const told = await aramexParcel('oto');
    t.oto.requests.length = 0;
    await t.carrierOrders.sweepTracking(OPTIONS);
    expect(t.oto.requests.filter((r) => JSON.stringify(r.json ?? {}).includes(told.waybill))).toEqual([]);
    await aramexParcel();
    await aramexParcel();
    t.rig.clock.advance(WAIT + 1000);
    expect((await t.carrierOrders.sweepTracking({ ...OPTIONS, perStore: 1 })).asked).toBe(1);
  });

  it('goes on when a carrier cannot be asked, counts it, and asks that parcel again after the wait', async () => {
    await quiet();
    await aramexParcel();
    t.aramex.failNext(50);
    const done = await t.carrierOrders.sweepTracking(OPTIONS);
    expect(done.failed).toBeGreaterThanOrEqual(1);
    t.aramex.failNext(0);
    t.rig.clock.advance(WAIT + 1000);
    expect((await t.carrierOrders.sweepTracking(OPTIONS)).failed).toBe(0);
  });
});
