// SHP-9: a delivery slot is never booked above its capacity, however many orders ask at once; the place comes back once when the order
// ends before delivery, and stays taken when it was delivered; the database itself refuses an overbooked slot.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { dayOf } from '../../src/modules/checkout/application/delivery.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

const day = (plus: number): string => dayOf(new Date(t.rig.clock.now().getTime() + plus * 86_400_000));
let nextDay = 2;
async function slotOf(capacity: number, plus = nextDay++): Promise<string> {
  const [slot] = await t.rig.service.shipping.createSlots(t.staff, { kind: 'delivery', date: day(plus), starts: '10:00', ends: '12:00', capacity });
  return slot?.id ?? '';
}
const codeOf = (reason: unknown): string | undefined => (isAppError(reason) ? reason.code : undefined);
const booked = async (slotId: string): Promise<number> => Number((await t.sql('SELECT booked FROM delivery_slots WHERE id = $1', [slotId]))[0]?.booked);
const open = async (slotId: string): Promise<number> => (await t.sql('SELECT 1 FROM slot_bookings WHERE slot_id = $1 AND released_at IS NULL', [slotId])).length;

describe('SHP-9: capacity under parallel orders', () => {
  it('gives the place to exactly as many orders as it holds, whoever is quicker, and the rest are told it is full', async () => {
    const slotId = await slotOf(3);
    const v = await t.variant({ stock: 100 });
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } })));
    const won = results.filter((r) => r.status === 'fulfilled');
    const lost = results.flatMap((r) => (r.status === 'rejected' ? [codeOf(r.reason)] : []));
    expect(won).toHaveLength(3);
    expect(lost).toHaveLength(9);
    for (const code of lost) expect(code).toBe('checkout.slot_full');
    expect(await booked(slotId)).toBe(3);
    expect(await open(slotId)).toBe(3);
    // The ones that lost left no order and no stock held behind them.
    expect((await t.sql('SELECT 1 FROM slot_bookings WHERE slot_id = $1', [slotId])).length).toBe(3);
  });

  it('is refused by the database when a writer other than the checkout tries to go over', async () => {
    const slotId = await slotOf(1);
    await expect(t.sql('UPDATE delivery_slots SET booked = 2 WHERE id = $1', [slotId])).rejects.toThrow(/booked|check/iu);
    expect(await booked(slotId)).toBe(0);
  });

  it('does not let the capacity be set below what is already booked', async () => {
    const slotId = await slotOf(2);
    const v = await t.variant();
    await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    await expect(t.rig.service.shipping.updateSlot(t.staff, slotId, { capacity: 1 })).rejects.toMatchObject({ code: 'checkout.slot_below_booked' });
    await t.rig.service.shipping.updateSlot(t.staff, slotId, { capacity: 5 });
    expect((await t.sql('SELECT capacity FROM delivery_slots WHERE id = $1', [slotId]))[0]?.capacity).toBe(5);
  });
});

describe('SHP-9: the place comes back once', () => {
  it('when the merchant rejects the order, and a second look frees nothing more', async () => {
    const slotId = await slotOf(2);
    const v = await t.variant();
    const a = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    expect(await booked(slotId)).toBe(2);
    await t.orders.perform(t.staff, a.orderId, { action: 'reject', reason: 'no stock' });
    expect(await booked(slotId)).toBe(1);
    await expect(t.orders.perform(t.staff, a.orderId, { action: 'reject', reason: 'again' })).rejects.toMatchObject({ code: 'orders.transition_refused' });
    expect(await booked(slotId)).toBe(1);
    // The freed place is bookable again, and the order that took it is the third.
    await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    expect(await booked(slotId)).toBe(2);
  });

  it('when a confirmed order is cancelled before it is sent', async () => {
    const slotId = await slotOf(1);
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    await t.confirm(placed.orderId);
    await t.orders.perform(t.staff, placed.orderId, { action: 'cancel', reason: 'asked' });
    expect(await booked(slotId)).toBe(0);
    expect(await open(slotId)).toBe(0);
  });

  it('when the confirmation time runs out and the order expires', async () => {
    const slotId = await slotOf(1);
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    t.rig.clock.advance(25 * 3_600_000);
    expect((await t.orders.expireDue()).expired).toBeGreaterThanOrEqual(1);
    expect((await t.sql('SELECT status FROM orders WHERE id = $1', [placed.orderId]))[0]?.status).toBe('expired');
    expect(await booked(slotId)).toBe(0);
  });

  it('but not when the order was delivered: the window was served, and it stays counted', async () => {
    const slotId = await slotOf(1);
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { slotId } });
    await t.confirm(placed.orderId);
    for (const action of ['ship', 'deliver', 'collect'] as const) await t.orders.perform(t.staff, placed.orderId, { action });
    expect(await booked(slotId)).toBe(1);
    expect(await open(slotId)).toBe(1);
  });
});

describe('SHP-9: which slots an order may take', () => {
  it('refuses a slot that is past, off, of the other kind or not there, and names the window on the order it took', async () => {
    const v = await t.variant();
    const lines = [{ variantId: v.variantId, quantity: 1 }];
    const past = await slotOf(1, -2);
    await expect(t.place({ lines, request: { slotId: past } })).rejects.toMatchObject({ code: 'checkout.slot_past' });
    const off = await slotOf(1);
    await t.rig.service.shipping.updateSlot(t.staff, off, { active: false });
    await expect(t.place({ lines, request: { slotId: off } })).rejects.toMatchObject({ code: 'checkout.slot_unknown' });
    await expect(t.place({ lines, request: { slotId: '00000000-0000-4000-8000-000000000000' } })).rejects.toMatchObject({ code: 'checkout.slot_unknown' });
    const place = await t.rig.service.shipping.createLocation(t.staff, { nameAr: 'ف', nameEn: 'P', hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '08:00', closes: '20:00' })) });
    const [pickupSlot] = await t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: place.id, date: day(40), starts: '10:00', ends: '11:00', capacity: 1 });
    await expect(t.place({ lines, request: { slotId: pickupSlot?.id ?? '' } })).rejects.toMatchObject({ code: 'checkout.slot_unknown' });
    const good = await slotOf(1);
    const placed = await t.place({ lines, request: { slotId: good } });
    expect((await t.orders.getOrder(t.staff, placed.orderId)).delivery.slot).toEqual({ date: String((await t.sql('SELECT slot_date::text AS d FROM delivery_slots WHERE id = $1', [good]))[0]?.d), starts: '10:00', ends: '12:00' });
  });

  it('makes a run of days from one window, and a second run over the same windows adds none', async () => {
    const first = await t.rig.service.shipping.createSlots(t.staff, { kind: 'delivery', date: day(20), days: 5, starts: '14:00', ends: '16:00', capacity: 4 });
    expect(first).toHaveLength(5);
    await expect(t.rig.service.shipping.createSlots(t.staff, { kind: 'delivery', date: day(20), days: 5, starts: '14:00', ends: '16:00', capacity: 4 })).rejects.toMatchObject({ code: 'checkout.slot_exists' });
    expect((await t.sql("SELECT 1 FROM delivery_slots WHERE starts = '14:00' AND slot_date >= $1::date AND slot_date < ($1::date + 5)", [day(20)])).length).toBe(5);
  });
});
