// APP-3 (spec 18.4): an app is not removed while it has work a merchant would lose: a payment still waiting for the shopper, or a
// refund the gateway has not been given. The refusal is written to the activity log. It goes through once the work is done.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appAudit, closeRig, createAppsRig, enableGateway, installState, makeVariant, payOnMoyasar, refusal, startMoyasarCard, type AppsRig } from './kit.ts';

let rig: AppsRig;
beforeAll(async () => {
  rig = await createAppsRig();
  await enableGateway(rig, 'moyasar');
});
afterAll(async () => {
  await closeRig(rig);
});

describe('APP-3: removing an app with work open', () => {
  it('is refused while a card payment waits for the shopper, with a line in the log, and the app stays', async () => {
    const variantId = await makeVariant(rig, { stock: 5 });
    const started = await startMoyasarCard(rig, variantId);
    const apps = rig.composition.apps;
    await apps.pause(rig.merchant, 'moyasar');
    expect(await refusal(apps.remove(rig.merchant, 'moyasar'))).toBe('apps.has_open_work');
    expect(await installState(rig, 'moyasar')).toBe('paused');
    expect((await appAudit(rig)).at(-1)).toBe('app.remove_refused');
    // A paused gateway still takes the money of a payment already begun.
    await payOnMoyasar(rig, started.providerRef);
    const hold = await rig.admin.query<{ status: string }>('SELECT status FROM payment_holds WHERE id = $1', [started.orderId]);
    expect(hold.rows[0]?.status).toBe('paid');
  });

  it('is refused while a refund has not reached the gateway, and goes through when it has', async () => {
    const paid = await rig.admin.query<{ id: string }>("SELECT id FROM payment_holds WHERE store_id = $1 AND status = 'paid' LIMIT 1", [rig.shop.storeId]);
    await rig.orders.perform(rig.owner, paid.rows[0]?.id ?? '', { action: 'cancel', refundedToCustomer: true });
    const apps = rig.composition.apps;
    expect(await refusal(apps.remove(rig.merchant, 'moyasar'))).toBe('apps.has_open_work');
    await rig.payments.forwardDue();
    await apps.remove(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('removed');
  });
});
