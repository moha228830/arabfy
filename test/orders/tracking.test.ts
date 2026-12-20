// ORD-20: the shopper finds an order by its tracking link, or by its number and phone. A wrong
// guess answers with the same words whichever part was wrong, and guesses are limited: after
// too many misses even the right answer is refused, until the window passes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOUR_MS, closeRig, createOrdersRig, freshIp, freshPhone, makeVariant, otherShop, place, perform, type OrdersRig } from './kit.ts';
import { TRACKING_LIMIT } from '../../src/modules/orders/application/shopper.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

const track = (query: Parameters<OrdersRigTrack>[0]['query'], ip: string, storeId = rig.shop.storeId) => rig.orders.trackOrder({ storeId, ip, query });
type OrdersRigTrack = typeof rig.orders.trackOrder;

describe('ORD-20: tracking an order', () => {
  it('finds it by the token, and by the number with the phone written in any way', async () => {
    const variantId = await makeVariant(rig);
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone });
    const byToken = await track({ token: placed.trackingToken }, freshIp());
    expect(byToken).toMatchObject({ number: placed.number, status: 'pending_confirmation', paymentMethod: 'cod' });
    expect(byToken.lines).toHaveLength(1);
    for (const written of [phone, `+966${phone.slice(1)}`, `00966${phone.slice(1)}`]) {
      await expect(track({ number: placed.number, phone: written }, freshIp()), written).resolves.toMatchObject({ number: placed.number });
    }
  });

  it('shows what the merchant did, and nothing of the other orders', async () => {
    const variantId = await makeVariant(rig);
    const placed = await place(rig, { variantId });
    await perform(rig, placed.orderId, { action: 'confirm' });
    expect(await track({ token: placed.trackingToken }, freshIp())).toMatchObject({ status: 'confirmed' });
    expect(Object.keys(await track({ token: placed.trackingToken }, freshIp()))).not.toContain('phone');
  });

  it('answers a wrong token, a wrong number, a wrong phone and a wrong store with the very same error', async () => {
    const variantId = await makeVariant(rig);
    const placed = await place(rig, { variantId });
    const other = await otherShop(rig);
    const misses = await Promise.all([
      track({ token: 'no-such-token' }, freshIp()).catch((e: unknown) => e),
      track({ number: placed.number + 500, phone: freshPhone() }, freshIp()).catch((e: unknown) => e),
      track({ number: placed.number, phone: '0500000000' }, freshIp()).catch((e: unknown) => e),
      track({ number: placed.number, phone: 'not a phone' }, freshIp()).catch((e: unknown) => e),
      track({ token: placed.trackingToken }, freshIp(), other.storeId).catch((e: unknown) => e),
    ]);
    for (const miss of misses) expect(miss).toMatchObject({ kind: 'not_found', code: 'orders.tracking_not_found' });
    expect(new Set(misses.map((m) => JSON.stringify(m, Object.getOwnPropertyNames(m).filter((k) => k !== 'stack')))).size).toBe(1);
  });

  it('refuses a source that missed too often, even with the right answer, and forgives it after the window', async () => {
    const variantId = await makeVariant(rig);
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone });
    const ip = freshIp();
    for (let i = 0; i < TRACKING_LIMIT.misses; i += 1) await expect(track({ number: placed.number, phone: freshPhone() }, ip)).rejects.toMatchObject({ code: 'orders.tracking_not_found' });
    await expect(track({ number: placed.number, phone }, ip)).rejects.toMatchObject({ kind: 'limit', code: 'orders.tracking_limited' });
    await expect(track({ token: placed.trackingToken }, ip)).rejects.toMatchObject({ code: 'orders.tracking_limited' });
    // Another address is not punished for it...
    await expect(track({ number: placed.number, phone }, freshIp())).rejects.toMatchObject({ code: 'orders.tracking_limited' });
    rig.advance(TRACKING_LIMIT.windowMs + 1);
    await expect(track({ number: placed.number, phone }, ip)).resolves.toMatchObject({ number: placed.number });
  });

  it('limits guessing one number from many addresses', async () => {
    const variantId = await makeVariant(rig);
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone });
    for (let i = 0; i < TRACKING_LIMIT.misses; i += 1) await expect(track({ number: placed.number, phone: freshPhone() }, freshIp())).rejects.toMatchObject({ code: 'orders.tracking_not_found' });
    await expect(track({ number: placed.number, phone }, freshIp())).rejects.toMatchObject({ code: 'orders.tracking_limited' });
    rig.advance(HOUR_MS);
    await expect(track({ number: placed.number, phone }, freshIp())).resolves.toMatchObject({ number: placed.number });
  });

  it('does not count a right answer as a miss', async () => {
    const variantId = await makeVariant(rig);
    const phone = freshPhone();
    const placed = await place(rig, { variantId, phone });
    const ip = freshIp();
    for (let i = 0; i < TRACKING_LIMIT.misses * 3; i += 1) await expect(track({ number: placed.number, phone }, ip)).resolves.toMatchObject({ number: placed.number });
  });
});
