// ORD-26: shipping again with empty courier fields keeps the name and the tracking number that
// were saved. Only a field that was sent changes, and clearing is an explicit act.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, createOrdersRig, drive, makeVariant, place, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function failedWithCourier(): Promise<string> {
  const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
  await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship', courierName: 'Aramex', trackingNumber: 'A-1' }, { action: 'fail' }]);
  return placed.orderId;
}

const courierOf = async (orderId: string): Promise<{ name: string; trackingNumber: string }> => (await rig.orders.getOrder(rig.owner, orderId)).courier;

describe('ORD-26: the saved courier stays unless it is changed on purpose', () => {
  it.each([
    ['nothing sent', {}],
    ['empty strings', { courierName: '', trackingNumber: '' }],
    ['blank strings', { courierName: '  ', trackingNumber: ' ' }],
  ])('a retry with %s keeps both', async (_label, fields) => {
    const orderId = await failedWithCourier();
    await drive(rig, orderId, [{ action: 'retry', ...fields }]);
    expect(await courierOf(orderId)).toEqual({ name: 'Aramex', trackingNumber: 'A-1' });
  });

  it('changes only the field that was sent', async () => {
    const orderId = await failedWithCourier();
    await drive(rig, orderId, [{ action: 'retry', trackingNumber: 'A-2' }]);
    expect(await courierOf(orderId)).toEqual({ name: 'Aramex', trackingNumber: 'A-2' });
  });

  it('a first ship with no courier leaves both empty', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }) });
    await drive(rig, placed.orderId, [{ action: 'confirm' }, { action: 'ship' }]);
    expect(await courierOf(placed.orderId)).toEqual({ name: '', trackingNumber: '' });
  });

  it('clears both on request, and a field sent with the request is kept', async () => {
    const orderId = await failedWithCourier();
    await drive(rig, orderId, [{ action: 'retry', clearCourier: true }, { action: 'fail' }]);
    expect(await courierOf(orderId)).toEqual({ name: '', trackingNumber: '' });
    await drive(rig, orderId, [{ action: 'retry', clearCourier: true, courierName: 'SMSA' }]);
    expect(await courierOf(orderId)).toEqual({ name: 'SMSA', trackingNumber: '' });
  });
});
