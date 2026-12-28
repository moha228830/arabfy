// COD (spec 18.16): which new orders are asked about, and what the shopper's answer does, through the real order service,
// the notification door and a fake Graph server.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DECLINE_REASON, CONFIRM_REASON, type ConfirmationSettings } from '../../src/modules/confirmations/index.ts';
import { refusal } from '../apps/kit.ts';
import { closeRig, createMarketingRig, delivery, press, type MarketingRig } from '../marketing/pixels-kit.ts';

let rig: MarketingRig;
beforeAll(async () => {
  rig = await createMarketingRig();
});
afterAll(async () => {
  await closeRig(rig);
});

const BASE: ConfirmationSettings = { mode: 'all', riskThreshold: 60, autoConfirm: true, autoCancel: true, noReplyHours: 24 };
const settings = (change: Partial<ConfirmationSettings> = {}) => rig.m27c.confirmations.saveSettings(rig.merchant, { ...BASE, ...change });
const status = async (orderId: string) => (await rig.orders.getOrder(rig.owner, orderId)).status;
const row = async (orderId: string) =>
  (await rig.admin.query<{ state: string; outcome: string | null; requests: number; requested_at: Date | null; delivered_at: Date | null; confirmed_at: Date | null; declined_at: Date | null; no_reply_at: Date | null }>(
    'SELECT state, outcome, requests, requested_at, delivered_at, confirmed_at, declined_at, no_reply_at FROM order_confirmations WHERE order_id = $1', [orderId])).rows[0];
const asked = (orderId: string) =>
  rig.admin.query<{ wamid: string }>("SELECT wamid FROM whatsapp_messages WHERE order_id = $1 AND kind = 'cod_confirm' AND status = 'sent' ORDER BY created_at DESC, id DESC LIMIT 1", [orderId]).then((r) => r.rows[0]?.wamid);

/** A new COD order that has been asked about; returns the order and the id of the message sent. */
async function askedOrder(): Promise<{ orderId: string; wamid: string }> {
  const { orderId } = await rig.order();
  await rig.pump();
  await rig.pump();
  const wamid = await asked(orderId);
  expect(wamid).toBeDefined();
  return { orderId, wamid: wamid ?? '' };
}

async function answer(wamid: string, pressed: 'confirm' | 'cancel', id?: string): Promise<void> {
  const note = press(wamid, pressed, { at: rig.now(), ...(id === undefined ? {} : { id }) });
  await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'whatsapp', body: note.body, headers: note.headers });
  await rig.composition.apps.runDue();
}

describe('COD: cash-on-delivery confirmation', () => {
  it('changes nothing while the app is off', async () => {
    await settings();
    const { orderId } = await rig.order();
    await rig.pump();
    expect(await row(orderId)).toBeUndefined();
    expect(await status(orderId)).toBe('pending_confirmation');
    expect(rig.graph.calls).toEqual([]);
    expect(await refusal(rig.m27c.confirmations.resend(rig.merchant, orderId))).toBe('confirmations.channel_off');
  });

  it('asks about nothing while the setting is off', async () => {
    await rig.enableWhatsapp();
    await settings({ mode: 'off' });
    const { orderId } = await rig.order();
    await rig.pump();
    await rig.pump();
    expect(await row(orderId)).toBeUndefined();
    expect(await asked(orderId)).toBeUndefined();
  });

  it('asks about every COD order with the two quick replies, and about no other order', async () => {
    await settings();
    const { orderId } = await askedOrder();
    const message = rig.graph.sent.filter((s) => s.template === 'arabfy_order_confirm').at(-1);
    expect(message?.payloads).toEqual(['cod_confirm', 'cod_cancel']);
    expect(await row(orderId)).toMatchObject({ state: 'requested', requests: 1 });
    expect((await row(orderId))?.requested_at).not.toBeNull();
    const manual = await rig.order({ method: 'manual' });
    await rig.pump();
    await rig.pump();
    expect(await row(manual.orderId)).toBeUndefined();
  });

  it('asks only about orders whose risk score reaches the threshold', async () => {
    await settings({ mode: 'risk', riskThreshold: 100 });
    const safe = await rig.order();
    await rig.pump();
    await rig.pump();
    expect(await row(safe.orderId)).toBeUndefined();
    expect(await asked(safe.orderId)).toBeUndefined();
    await settings({ mode: 'risk', riskThreshold: 1 });
    // A shopper with a refused order behind them has a score.
    const first = await rig.order();
    for (const action of ['confirm', 'prepare', 'ship', 'fail', 'back'] as const) await rig.orders.perform(rig.merchant, first.orderId, { action });
    const second = await rig.order({ phone: first.phone });
    await rig.pump();
    await rig.pump();
    expect(await row(second.orderId)).toMatchObject({ state: 'requested' });
  });

  it('records delivery of the question', async () => {
    await settings();
    const { orderId, wamid } = await askedOrder();
    const note = delivery(wamid, 'delivered', rig.now());
    await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'whatsapp', body: note.body, headers: note.headers });
    await rig.composition.apps.runDue();
    expect(await row(orderId)).toMatchObject({ state: 'delivered' });
  });

  it('confirms the order with the existing action, as the app, audited', async () => {
    await settings();
    const { orderId, wamid } = await askedOrder();
    await answer(wamid, 'confirm');
    expect(await status(orderId)).toBe('confirmed');
    expect(await row(orderId)).toMatchObject({ state: 'confirmed', outcome: 'confirmed_order' });
    const events = await rig.admin.query<{ actor_kind: string; note: string }>("SELECT actor_kind, row_to_json(e)::text AS note FROM order_status_history e WHERE order_id = $1 AND actor_kind = 'app'", [orderId]);
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]?.note).toContain(CONFIRM_REASON);
  });

  it('cancels a declined order with the reason, and only marks it when the store says so', async () => {
    await settings();
    const first = await askedOrder();
    await answer(first.wamid, 'cancel');
    expect(await status(first.orderId)).toBe('rejected');
    expect(await row(first.orderId)).toMatchObject({ state: 'declined', outcome: 'rejected_order' });
    const events = await rig.admin.query<{ note: string }>("SELECT row_to_json(e)::text AS note FROM order_status_history e WHERE order_id = $1 AND actor_kind = 'app'", [first.orderId]);
    expect(events.rows[0]?.note).toContain(DECLINE_REASON);
    await settings({ autoCancel: false, autoConfirm: false });
    const declined = await askedOrder();
    await answer(declined.wamid, 'cancel');
    expect(await status(declined.orderId)).toBe('pending_confirmation');
    expect(await row(declined.orderId)).toMatchObject({ state: 'declined', outcome: 'marked' });
    const confirmed = await askedOrder();
    await answer(confirmed.wamid, 'confirm');
    expect(await status(confirmed.orderId)).toBe('pending_confirmation');
    expect(await row(confirmed.orderId)).toMatchObject({ state: 'confirmed', outcome: 'marked' });
    expect((await row(confirmed.orderId))?.confirmed_at).not.toBeNull();
  });

  it('takes the first answer only', async () => {
    // A later "cancel" after a "confirm" must not reach the order, whatever the store does with cancellations.
    await settings({ autoConfirm: false, autoCancel: true });
    const { orderId, wamid } = await askedOrder();
    await answer(wamid, 'confirm');
    await answer(wamid, 'cancel');
    expect(await status(orderId)).toBe('pending_confirmation');
    expect(await row(orderId)).toMatchObject({ state: 'confirmed', outcome: 'marked' });
  });

  it('never moves an order the merchant has moved, also when both arrive together', async () => {
    await settings();
    const moved = await askedOrder();
    await rig.orders.perform(rig.merchant, moved.orderId, { action: 'confirm' });
    await answer(moved.wamid, 'cancel');
    expect(await status(moved.orderId)).toBe('confirmed');
    expect(await row(moved.orderId)).toMatchObject({ state: 'declined', outcome: 'order_moved' });
    for (let i = 0; i < 5; i += 1) {
      const race = await askedOrder();
      const [merchant] = await Promise.allSettled([rig.orders.perform(rig.merchant, race.orderId, { action: 'confirm' }), answer(race.wamid, 'cancel')]);
      const end = await status(race.orderId);
      const after = await row(race.orderId);
      // Whoever came first won, and the record says what happened.
      expect([end, after?.outcome]).toEqual(merchant.status === 'fulfilled' ? ['confirmed', 'order_moved'] : ['rejected', 'rejected_order']);
    }
  });

  it('ignores a reply that names another store’s message', async () => {
    await settings();
    const { orderId, wamid } = await askedOrder();
    const other = await rig.catalog.stores.td.db.withStore('99999999-9999-4999-8999-999999999999', () => Promise.resolve());
    expect(other).toBeUndefined();
    await rig.m27c.confirmations.reply('99999999-9999-4999-8999-999999999999', wamid, 'declined');
    expect(await status(orderId)).toBe('pending_confirmation');
    expect(await row(orderId)).toMatchObject({ state: 'requested', outcome: null });
  });

  it('marks an unanswered question as no reply after the stated time', async () => {
    await settings({ noReplyHours: 2 });
    const { orderId } = await askedOrder();
    rig.catalog.stores.clock.advance(60 * 60_000);
    await rig.pump();
    expect(await row(orderId)).toMatchObject({ state: 'requested' });
    rig.catalog.stores.clock.advance(61 * 60_000);
    await rig.pump();
    expect(await row(orderId)).toMatchObject({ state: 'no_reply' });
    expect((await row(orderId))?.no_reply_at).not.toBeNull();
    expect(await status(orderId)).toBe('pending_confirmation');
  });

  it('resends a limited number of times, with a pause between', async () => {
    await settings({ noReplyHours: 168 });
    const { orderId, wamid } = await askedOrder();
    expect(await refusal(rig.m27c.confirmations.resend(rig.merchant, orderId))).toBe('confirmations.resend_too_soon');
    const ids = new Set([wamid]);
    for (let i = 0; i < 3; i += 1) {
      rig.catalog.stores.clock.advance(11 * 60_000);
      await rig.m27c.confirmations.resend(rig.merchant, orderId);
      await rig.pump();
      ids.add((await asked(orderId)) ?? '');
    }
    expect(ids.size).toBe(4);
    rig.catalog.stores.clock.advance(11 * 60_000);
    expect(await refusal(rig.m27c.confirmations.resend(rig.merchant, orderId))).toBe('confirmations.resend_limit');
    expect((await rig.m27c.confirmations.get(rig.merchant, orderId)).canResend).toBe(false);
  });

  it('lists the states with a filter for the orders screen', async () => {
    await settings({ autoCancel: false, autoConfirm: false });
    const { orderId, wamid } = await askedOrder();
    await answer(wamid, 'cancel');
    const declined = await rig.m27c.confirmations.list(rig.merchant, { state: 'declined', limit: 100 });
    expect(declined.items.map((i) => i.orderId)).toContain(orderId);
    expect(declined.items.every((i) => i.state === 'declined')).toBe(true);
    const first = await rig.m27c.confirmations.list(rig.merchant, { limit: 2 });
    const second = await rig.m27c.confirmations.list(rig.merchant, { limit: 2, cursor: first.nextCursor ?? '' });
    expect(new Set([...first.items, ...second.items].map((i) => i.orderId)).size).toBe(4);
  });
});
