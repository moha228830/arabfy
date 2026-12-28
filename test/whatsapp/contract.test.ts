// WAP (spec 18.16): the WhatsApp Cloud API contract against a fake Graph server: activation, the order templates, the signed
// notifications and the subscription check.
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyTokenOf } from '../../src/apps/whatsapp/whatsapp.ts';
import { ACCESS_TOKEN, APP_SECRET, PHONE_ID, WABA_ID, closeRig, createMarketingRig, delivery, press, type MarketingRig } from '../marketing/pixels-kit.ts';
import { refusal } from '../apps/kit.ts';

let rig: MarketingRig;
beforeAll(async () => {
  rig = await createMarketingRig();
});
afterAll(async () => {
  await closeRig(rig);
});

const messages = async () =>
  (await rig.admin.query<{ kind: string; status: string; attempts: number; delivery_status: string | null; wamid: string | null; order_id: string }>(
    'SELECT kind, status, attempts, delivery_status, wamid, order_id FROM whatsapp_messages WHERE store_id = $1 ORDER BY created_at, id', [rig.shop.storeId])).rows;
const inbound = async (): Promise<number> => Number((await rig.admin.query<{ n: string }>("SELECT count(*) AS n FROM app_inbound WHERE store_id = $1 AND app_id = 'whatsapp'", [rig.shop.storeId])).rows[0]?.n);
const send = (note: { body: Uint8Array; headers: Record<string, string> }) => rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'whatsapp', body: note.body, headers: note.headers });

describe('WAP: WhatsApp on the merchant’s number', () => {
  it('queues and sends nothing for a store without the app', async () => {
    await rig.order();
    await rig.pump();
    expect(await messages()).toEqual([]);
    expect(rig.graph.calls).toEqual([]);
  });

  it('checks the token against the phone-number endpoint on activation and sends nothing', async () => {
    const apps = rig.composition.apps;
    await apps.install(rig.merchant, 'whatsapp');
    await apps.configure(rig.merchant, 'whatsapp', { phone_number_id: PHONE_ID, business_account_id: WABA_ID, access_token: 'wrong-token-wrong-token-000', app_secret: APP_SECRET });
    expect(await refusal(apps.enable(rig.merchant, 'whatsapp'))).not.toBe('no refusal');
    await apps.configure(rig.merchant, 'whatsapp', { access_token: ACCESS_TOKEN });
    await apps.enable(rig.merchant, 'whatsapp');
    const last = rig.graph.calls.at(-1);
    expect([last?.method, last?.url.pathname, last?.url.searchParams.get('fields')]).toEqual(['GET', `/v23.0/${PHONE_ID}`, 'id,display_phone_number']);
    expect(rig.graph.sent).toEqual([]);
  });

  it('sends the received template with the store, number and total to the order’s phone, once', async () => {
    const order = await rig.order();
    await rig.pump();
    await rig.pump();
    const sent = rig.graph.sent.filter((s) => s.template === 'arabfy_order_received');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ language: 'ar', to: `966${order.phone.replace(/^(\+?966|0)/u, '')}` });
    expect(sent[0]?.params).toHaveLength(3);
    expect((await messages()).filter((m) => m.order_id === order.orderId)).toMatchObject([{ kind: 'order_received', status: 'sent' }]);
  });

  it('sends the shipped template with the tracking link and the delivered one when the shipment moves', async () => {
    const order = await rig.order();
    for (const action of ['confirm', 'prepare', 'ship'] as const) await rig.orders.perform(rig.merchant, order.orderId, { action });
    await rig.pump();
    const shipped = rig.graph.sent.at(-1);
    expect(shipped?.template).toBe('arabfy_order_shipped');
    expect(shipped?.params[2]).toMatch(/^https:\/\/checkout\.stores\.test\/o\/[a-z0-9-]+\/[^/?]+\?lang=ar$/u);
    await rig.orders.perform(rig.merchant, order.orderId, { action: 'deliver' });
    await rig.pump();
    expect(rig.graph.sent.at(-1)?.template).toBe('arabfy_order_delivered');
  });

  it('sends the delivered template with the review link when the reviews module gives one (spec 18.15)', async () => {
    const order = await rig.order();
    rig.reviewLinks.set(order.orderId, 'https://shop.stores.test/r/x/y/z');
    for (const action of ['confirm', 'prepare', 'ship', 'deliver'] as const) await rig.orders.perform(rig.merchant, order.orderId, { action });
    await rig.pump();
    const delivered = rig.graph.sent.at(-1);
    expect(delivered?.template).toBe('arabfy_order_delivered_review');
    expect(delivered?.params).toContain('https://shop.stores.test/r/x/y/z');
  });

  it('is given the reviews module\'s link by the program itself', () => {
    expect(readFileSync(new URL('../../src/main.ts', import.meta.url), 'utf8')).toMatch(/composeMessaging\(\{[^\n]*reviewLink: \(storeId, subdomain, orderId\) => engagement\.reviews\.linkFor\(storeId, subdomain, orderId\)/u);
  });

  it('retries a failed send, records it, and never stops the order', async () => {
    rig.graph.failWith = 500;
    const order = await rig.order();
    await rig.pump();
    let row = (await messages()).find((m) => m.order_id === order.orderId);
    expect(row).toMatchObject({ status: 'pending', attempts: 1 });
    expect((await rig.orders.getOrder(rig.owner, order.orderId)).status).toBe('pending_confirmation');
    rig.graph.failWith = undefined;
    rig.catalog.stores.clock.advance(2 * 60_000);
    await rig.pump();
    row = (await messages()).find((m) => m.order_id === order.orderId);
    expect(row).toMatchObject({ status: 'sent' });
  });

  it('accepts a notification signed with the app secret, refuses a wrong signature and a changed body, and records each message once', async () => {
    const sent = rig.graph.sent.at(-1)?.id ?? '';
    const before = await inbound();
    const at = rig.now();
    const good = delivery(sent, 'delivered', at);
    await send(good);
    await send(good);
    expect(await inbound()).toBe(before + 1);
    const forged = press(sent, 'confirm', { at, secret: 'another-secret-another-secret' });
    expect(await refusal(send(forged))).toBe('apps.notification_rejected');
    const changed = delivery(sent, 'read', at);
    const bytes = new TextEncoder().encode(new TextDecoder().decode(changed.body).replace('"read"', '"sent"'));
    expect(await refusal(send({ ...changed, body: bytes }))).toBe('apps.notification_rejected');
    expect(await inbound()).toBe(before + 1);
    await rig.composition.apps.runDue();
    expect((await messages()).find((m) => m.wamid === sent)?.delivery_status).toBe('delivered');
  });

  it('answers the subscription check only with the store’s verify token', async () => {
    const token = verifyTokenOf({ storeId: rig.shop.storeId, secrets: { app_secret: APP_SECRET } }) ?? '';
    expect(token).toBe(createHmac('sha256', APP_SECRET).update(`arabfy-wa-verify:${rig.shop.storeId}`).digest('hex').slice(0, 32));
    const ask = (given: string, mode = 'subscribe') => rig.composition.apps.challenge(rig.shop.storeId, 'whatsapp', { 'hub.mode': mode, 'hub.verify_token': given, 'hub.challenge': '1158201444' });
    expect(await ask(token)).toBe('1158201444');
    expect(await refusal(ask('0'.repeat(32)))).toBe('apps.notification_rejected');
    expect(await refusal(ask(token, 'unsubscribe'))).toBe('apps.notification_rejected');
    expect(await refusal(rig.composition.apps.challenge(rig.shop.storeId, 'moyasar', {}))).toBe('apps.not_found');
  });
});
