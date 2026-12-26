// APP-11 (spec 18.4): the notification address of m19, /v1/payments/:storeId/card/notify, keeps working. For a store that has a
// gateway installed it hands the notification to the one entry (so it is checked, recorded once and answered at once); for a
// store with none it behaves exactly as it did.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { APPS_MESSAGES } from '../../src/modules/apps/http/messages.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { PAYMENTS_MESSAGES } from '../../src/modules/payments/http/messages.ts';
import { installNotificationBody, paymentsRoutes } from '../../src/modules/payments/http/notify-routes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { captured, closeRig, createAppsRig, enableGateway, holdRow, makeVariant, startCard, startMoyasarCard, type AppsRig } from './kit.ts';

let rig: AppsRig;
let fx: Fixture;

beforeAll(async () => {
  rig = await createAppsRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, PAYMENTS_MESSAGES, APPS_MESSAGES)) },
    prepare: installNotificationBody,
    extra: [paymentsRoutes({ payments: rig.payments })],
  });
});
afterAll(async () => {
  await fx.server.close();
  await closeRig(rig);
});

async function legacy(body: Uint8Array, headers: Record<string, string>): Promise<number> {
  const response = await fx.server.app.inject({ method: 'POST', url: `/v1/payments/${rig.shop.storeId}/card/notify`, headers: { 'content-type': 'application/json', ...headers }, payload: Buffer.from(body) });
  return response.statusCode;
}

describe('APP-11: the old notification address', () => {
  it('works as it did for a store with no gateway installed: the built-in provider reads it', async () => {
    const started = await startCard(rig, { variantId: await makeVariant(rig, { stock: 3 }) });
    const note = rig.provider.notification(captured(started));
    expect(await legacy(note.body, note.headers)).toBe(200);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('hands a store’s notification to the one entry once a gateway is installed: recorded, answered, done by the worker', async () => {
    await enableGateway(rig, 'moyasar');
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const note = rig.moyasar.webhook('payment_paid', payment.id);
    expect(await legacy(note.body, note.headers)).toBe(200);
    expect(await legacy(note.body, note.headers)).toBe(200);
    const recorded = await rig.admin.query('SELECT 1 FROM app_inbound WHERE store_id = $1 AND event_key = $2', [rig.shop.storeId, `paid:${payment.id}`]);
    expect(recorded.rows).toHaveLength(1);
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    await rig.composition.apps.runDue();
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('refuses a forged one with the same 400 as the new address', async () => {
    const forged = rig.moyasar.webhook('payment_paid', 'pay_x', { token: 'wrong-token-value-1' });
    expect(await legacy(forged.body, forged.headers)).toBe(400);
  });
});
