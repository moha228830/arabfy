// ORD-16: the fourth waiting order from one number is refused, and a quantity above the limit is
// refused. Beside them, the hourly cap per address. Every cap is counted under the shopper's turn,
// so orders made at the same moment cannot both pass. A refusal leaves no stock, no key, no order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAppError } from '../../src/kernel/errors.ts';
import { MAX_ORDERS_PER_IP_PER_HOUR } from '../../src/modules/orders/application/place.ts';
import { HOUR_MS, closeRig, countOf, createOrdersRig, freshIp, freshPhone, makeVariant, perform, place, stockOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('ORD-16: the pending cap per number', () => {
  it('refuses the fourth order waiting for confirmation from one number', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    for (let i = 0; i < 3; i += 1) await place(rig, { variantId, phone });
    await expect(place(rig, { variantId, phone })).rejects.toMatchObject({ kind: 'limit', code: 'orders.phone_pending_cap' });
    expect(await stockOf(rig, variantId)).toBe(7);
    expect(await countOf(rig, 'orders', 'phone = $1', [`+966${phone.slice(1)}`])).toBe(3);
  });

  it('counts the number in whatever way it is written', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    for (const phone of ['0551230001', '+966551230001', '966 55 123 0001']) await place(rig, { variantId, phone });
    await expect(place(rig, { variantId, phone: '٠٥٥١٢٣٠٠٠١' })).rejects.toMatchObject({ code: 'orders.phone_pending_cap' });
  });

  it('lets the number order again once one of its orders is answered, and not before', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    const first = await place(rig, { variantId, phone });
    await place(rig, { variantId, phone });
    await place(rig, { variantId, phone });
    await expect(place(rig, { variantId, phone })).rejects.toMatchObject({ code: 'orders.phone_pending_cap' });
    await perform(rig, first.orderId, { action: 'confirm' });
    await expect(place(rig, { variantId, phone })).resolves.toMatchObject({ status: 'pending_confirmation' });
  });

  it('lets exactly three of many orders made at the same moment by one number through', async () => {
    const variantId = await makeVariant(rig, { stock: 20 });
    const phone = freshPhone();
    const results = await Promise.allSettled(Array.from({ length: 9 }, () => place(rig, { variantId, phone })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results.filter((x) => x.status === 'rejected')) expect(r.reason).toMatchObject({ code: 'orders.phone_pending_cap' });
    expect(await stockOf(rig, variantId)).toBe(17);
  });

  it('does not count the orders of other numbers, nor a number\'s ended orders', async () => {
    const variantId = await makeVariant(rig, { stock: 10 });
    const phone = freshPhone();
    for (let i = 0; i < 3; i += 1) {
      const placed = await place(rig, { variantId, phone });
      await perform(rig, placed.orderId, { action: 'reject' });
    }
    await expect(place(rig, { variantId, phone })).resolves.toMatchObject({ status: 'pending_confirmation' });
  });
});

/** Five orders from one device, each answered, so they count against the hour and not as five waiting ones. */
async function fiveConfirmed(variantId: string, ip: string, phone: string): Promise<void> {
  for (let i = 0; i < 5; i += 1) await perform(rig, (await place(rig, { variantId, ip, phone })).orderId, { action: 'confirm' });
}

describe('ORD-16: the cap per device (address and number together) and the ceiling per address', () => {
  it('refuses the sixth order in an hour from one address AND one number, and says how long to wait', async () => {
    const variantId = await makeVariant(rig, { stock: 20 });
    const ip = freshIp();
    const phone = freshPhone();
    await fiveConfirmed(variantId, ip, phone);
    rig.advance(20 * 60 * 1000);
    const refused = await place(rig, { variantId, ip, phone }).catch((e: unknown) => e);
    expect(refused).toMatchObject({ kind: 'limit', code: 'orders.ip_cap' });
    // The first of the five leaves the hour in 40 minutes.
    expect(isAppError(refused) ? refused.details : undefined).toEqual({ retryAfterSeconds: 40 * 60 });
    expect(await stockOf(rig, variantId)).toBe(15);
    // Another number on the same address is not the same device.
    await expect(place(rig, { variantId, ip })).resolves.toMatchObject({ status: 'pending_confirmation' });
    // The same number from another address is not either.
    await expect(place(rig, { variantId, phone })).resolves.toMatchObject({ status: 'pending_confirmation' });
  });

  it('lets the device order again when the first of its five has left the hour', async () => {
    const variantId = await makeVariant(rig, { stock: 20 });
    const ip = freshIp();
    const phone = freshPhone();
    await fiveConfirmed(variantId, ip, phone);
    rig.advance(HOUR_MS - 1);
    await expect(place(rig, { variantId, ip, phone })).rejects.toMatchObject({ code: 'orders.ip_cap' });
    rig.advance(2);
    await expect(place(rig, { variantId, ip, phone })).resolves.toMatchObject({ status: 'pending_confirmation' });
  });

  it('does not block a shared address: shoppers with their own numbers keep ordering up to the per-address ceiling', async () => {
    const variantId = await makeVariant(rig, { stock: 60 });
    const ip = freshIp();
    for (let i = 0; i < MAX_ORDERS_PER_IP_PER_HOUR; i += 1) await place(rig, { variantId, ip });
    await expect(place(rig, { variantId, ip })).rejects.toMatchObject({ kind: 'limit', code: 'orders.ip_cap' });
  }, 60_000);

  it('lets exactly the ceiling through when many shoppers of one address order at the same moment', async () => {
    const variantId = await makeVariant(rig, { stock: 80 });
    const ip = freshIp();
    const results = await Promise.allSettled(Array.from({ length: MAX_ORDERS_PER_IP_PER_HOUR + 8 }, () => place(rig, { variantId, ip })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(MAX_ORDERS_PER_IP_PER_HOUR);
    expect(await stockOf(rig, variantId)).toBe(80 - MAX_ORDERS_PER_IP_PER_HOUR);
  }, 60_000);
});

describe('ORD-16: the quantity limit', () => {
  it('refuses a line above ten, and accepts ten', async () => {
    const variantId = await makeVariant(rig, { stock: 50 });
    await expect(place(rig, { variantId, quantity: 11 })).rejects.toMatchObject({ kind: 'invalid', code: 'orders.quantity_cap', details: { cap: 10 } });
    expect(await stockOf(rig, variantId)).toBe(50);
    await expect(place(rig, { variantId, quantity: 10 })).resolves.toMatchObject({ status: 'pending_confirmation' });
    expect(await stockOf(rig, variantId)).toBe(40);
  });

  it('adds up one variant named on two lines before judging the limit', async () => {
    const variantId = await makeVariant(rig, { stock: 50 });
    const input = { ...(await import('./kit.ts')).placeInput(rig, { variantId }) };
    const twice = { ...input, request: { ...input.request, lines: [{ variantId, quantity: 6 }, { variantId, quantity: 6 }] } };
    await expect(rig.orders.placeOrder(twice)).rejects.toMatchObject({ code: 'orders.quantity_cap' });
  });

  it('follows the merchant\'s own limit, up and down', async () => {
    const variantId = await makeVariant(rig, { stock: 100 });
    await rig.orders.updateSettings(rig.owner, { lineQuantityCap: 3 });
    await expect(place(rig, { variantId, quantity: 4 })).rejects.toMatchObject({ code: 'orders.quantity_cap', details: { cap: 3 } });
    await rig.orders.updateSettings(rig.owner, { lineQuantityCap: 40 });
    await expect(place(rig, { variantId, quantity: 40 })).resolves.toMatchObject({ status: 'pending_confirmation' });
    await rig.orders.updateSettings(rig.owner, { lineQuantityCap: 10 });
  });

  it('refuses a quantity that is not a whole number of one or more, and no lines at all', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    for (const quantity of [0, -1, 1.5, Number.NaN, 2 ** 53]) await expect(place(rig, { variantId, quantity }), String(quantity)).rejects.toMatchObject({ code: 'orders.lines_invalid' });
    const input = (await import('./kit.ts')).placeInput(rig, { variantId });
    await expect(rig.orders.placeOrder({ ...input, request: { ...input.request, lines: [] } })).rejects.toMatchObject({ code: 'orders.lines_invalid' });
    await expect(rig.orders.placeOrder({ ...input, request: { ...input.request, lines: [{ variantId: 'nope', quantity: 1 }] } })).rejects.toMatchObject({ code: 'orders.lines_invalid' });
    expect(await stockOf(rig, variantId)).toBe(5);
  });
});
