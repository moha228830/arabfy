// SHP-8: pickup from the store: opening hours, no delivery fee, the order keeps the location as it was, and a window outside the hours
// is not taken, neither when the slot is made nor when the order is (hours can change in between).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { dayOf } from '../../src/modules/checkout/application/delivery.ts';
import { createShippingRig, type ShippingRig } from './kit.ts';

let t: ShippingRig;
beforeAll(async () => {
  t = await createShippingRig();
});
afterAll(async () => {
  await t.close();
});

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '09:00', closes: '17:00' }));
const day = (plus: number): string => dayOf(new Date(t.rig.clock.now().getTime() + plus * 86_400_000));

async function location(over: { nameEn?: string; hours?: typeof EVERY_DAY } = {}) {
  return t.rig.service.shipping.createLocation(t.staff, { nameAr: 'فرع العليا', nameEn: over.nameEn ?? 'Olaya branch', address: 'Olaya St 12', phone: '+966500000001', hours: over.hours ?? EVERY_DAY });
}

describe('SHP-8: pickup', () => {
  it('takes an order with no delivery fee, and the order keeps the location and the window as they were', async () => {
    const place = await location();
    const [slot] = await t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: place.id, date: day(2), starts: '10:00', ends: '11:00', capacity: 5 });
    const v = await t.variant({ priceMinor: 4000n });
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: place.id }, slotId: slot?.id ?? '' } });
    const order = await t.orders.getOrder(t.staff, placed.orderId);
    expect(order.deliveryMinor).toBe('0');
    expect(order.totalMinor).toBe('4000');
    expect(order.delivery).toMatchObject({ mode: 'pickup', rateKind: 'pickup', pickup: { name: { en: 'Olaya branch' }, address: 'Olaya St 12' }, slot: { date: day(2), starts: '10:00', ends: '11:00' } });
    // The place changes its name and address later: the order still says what it said.
    await t.rig.service.shipping.updateLocation(t.staff, place.id, { nameAr: 'نقل', nameEn: 'Moved', address: 'Elsewhere', hours: EVERY_DAY });
    const after = await t.orders.getOrder(t.staff, placed.orderId);
    expect(after.delivery.pickup).toMatchObject({ name: { en: 'Olaya branch' }, address: 'Olaya St 12' });
  });

  it('takes pickup with no slots when the place has none, and asks for one when the place has slots', async () => {
    const bare = await location({ nameEn: 'No slots' });
    const v = await t.variant();
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: bare.id } } });
    expect((await t.orders.getOrder(t.staff, placed.orderId)).delivery).toMatchObject({ mode: 'pickup', slot: null });
    const withSlots = await location({ nameEn: 'With slots' });
    await t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: withSlots.id, date: day(1), starts: '10:00', ends: '11:00', capacity: 1 });
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: withSlots.id } } })).rejects.toMatchObject({ code: 'checkout.slot_required' });
  });

  it('does not make a slot outside the opening hours of its place, nor on a day it is shut', async () => {
    const weekdayOnly = await location({ nameEn: 'Mondays', hours: [{ weekday: 1, opens: '09:00', closes: '12:00' }] });
    const monday = [1, 2, 3, 4, 5, 6, 7, 8].map(day).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1) ?? '';
    const tuesday = day(([1, 2, 3, 4, 5, 6, 7, 8].map(day).indexOf(monday)) + 2);
    const make = (date: string, starts: string, ends: string) => t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: weekdayOnly.id, date, starts, ends, capacity: 1 });
    await expect(make(monday, '11:30', '12:30')).rejects.toMatchObject({ code: 'checkout.slot_outside_hours' });
    await expect(make(monday, '08:00', '09:30')).rejects.toMatchObject({ code: 'checkout.slot_outside_hours' });
    await expect(make(tuesday, '09:00', '10:00')).rejects.toMatchObject({ code: 'checkout.slot_outside_hours' });
    await expect(make(monday, '09:00', '12:00')).resolves.toHaveLength(1);
  });

  it('refuses a slot whose place changed its hours after the slot was made, and books nothing', async () => {
    const place = await location({ nameEn: 'Shifts' });
    const [slot] = await t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: place.id, date: day(3), starts: '10:00', ends: '11:00', capacity: 2 });
    await t.rig.service.shipping.updateLocation(t.staff, place.id, { nameAr: 'ن', nameEn: 'Shifts', hours: EVERY_DAY.map((h) => ({ ...h, opens: '12:00' })) });
    const v = await t.variant();
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: place.id }, slotId: slot?.id ?? '' } })).rejects.toMatchObject({ code: 'checkout.slot_outside_hours' });
    expect((await t.sql('SELECT booked FROM delivery_slots WHERE id = $1', [slot?.id]))[0]?.booked).toBe(0);
  });

  it('refuses a place that is off, deleted or not the store\'s, and a slot of another place', async () => {
    const v = await t.variant();
    const off = await location({ nameEn: 'Off' });
    await t.rig.service.shipping.updateLocation(t.staff, off.id, { nameAr: 'ن', nameEn: 'Off', active: false });
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: off.id } } })).rejects.toMatchObject({ code: 'checkout.pickup_unknown' });
    const gone = await location({ nameEn: 'Gone' });
    await t.rig.service.shipping.deleteLocation(t.staff, gone.id);
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: gone.id } } })).rejects.toMatchObject({ code: 'checkout.pickup_unknown' });
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: randomUUID() } } })).rejects.toMatchObject({ code: 'checkout.pickup_unknown' });
    const a = await location({ nameEn: 'A' });
    const b = await location({ nameEn: 'B' });
    const [slotOfB] = await t.rig.service.shipping.createSlots(t.staff, { kind: 'pickup', locationId: b.id, date: day(1), starts: '10:00', ends: '11:00', capacity: 1 });
    await expect(t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], request: { pickup: { locationId: a.id }, slotId: slotOfB?.id ?? '' } })).rejects.toMatchObject({ code: 'checkout.slot_unknown' });
  });

  it('does not charge the cash-on-delivery fee as a delivery fee, and a pickup order is paid like any other', async () => {
    const place = await location({ nameEn: 'Paid' });
    const v = await t.variant({ priceMinor: 2500n });
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 2 }], method: 'manual', request: { pickup: { locationId: place.id } } });
    const order = await t.orders.getOrder(t.staff, placed.orderId);
    expect(order).toMatchObject({ deliveryMinor: '0', subtotalMinor: '5000', totalMinor: '5000', paymentMethod: 'manual' });
  });
});
