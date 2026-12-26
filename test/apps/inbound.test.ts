// APP-6 (spec 18.4): one entry takes every outside notification. It checks the signature and the age, records the notification
// exactly once, answers at once, and leaves the work to the worker. Nothing a notification says is trusted before it is checked,
// and a notification twice changes nothing the second time.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_AGE_MS, MAX_AHEAD_MS, MAX_ATTEMPTS } from '../../src/modules/apps/index.ts';
import { ledgerOf } from '../payments/ledger-kit.ts';
import { closeRig, createAppsRig, enableGateway, hasOrder, holdRow, makeVariant, refusal, startMoyasarCard, type AppsRig } from './kit.ts';

let rig: AppsRig;
beforeAll(async () => {
  rig = await createAppsRig();
  await enableGateway(rig, 'moyasar');
});
afterAll(async () => {
  await closeRig(rig);
});

const received = async (): Promise<number> => Number((await rig.admin.query<{ n: string }>('SELECT count(*) AS n FROM app_inbound WHERE store_id = $1', [rig.shop.storeId])).rows[0]?.n);
const send = (note: { body: Uint8Array; headers: Record<string, string> }): Promise<void> => rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'moyasar', body: note.body, headers: note.headers });

describe('APP-6: the one notification entry', () => {
  it('answers before the work is done: the notification is recorded and nothing else has happened yet', async () => {
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    await send(rig.moyasar.webhook('payment_paid', payment.id));
    expect(await hasOrder(rig, started.orderId)).toBe(false);
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    const row = await rig.admin.query<{ status: string }>("SELECT status FROM app_inbound WHERE event_key = $1", [`paid:${payment.id}`]);
    expect(row.rows[0]?.status).toBe('pending');
    // The worker does it.
    await rig.composition.apps.runDue();
    expect(await hasOrder(rig, started.orderId)).toBe(true);
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('records the same notification once, however often the provider sends it, and the work changes nothing the second time', async () => {
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const before = await received();
    for (let i = 0; i < 3; i += 1) await send(rig.moyasar.webhook('payment_paid', payment.id, { id: `evt-resend-${String(i)}` }));
    expect(await received()).toBe(before + 1);
    await rig.composition.apps.runDue();
    await rig.composition.apps.runDue();
    const orders = await rig.admin.query('SELECT 1 FROM orders WHERE id = $1', [started.orderId]);
    expect(orders.rows).toHaveLength(1);
    expect((await ledgerOf(rig, started.orderId)).filter((r) => r.kind === 'capture')).toHaveLength(1);
  });

  it('refuses a bad signature and records nothing', async () => {
    const before = await received();
    const forged = rig.moyasar.webhook('payment_paid', 'pay_nothing', { token: 'not-the-token-at-all' });
    expect(await refusal(send(forged))).toBe('apps.notification_rejected');
    expect(await received()).toBe(before);
  });

  it('refuses a notification older than a day, and one dated in the future', async () => {
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const now = rig.now().getTime();
    const old = rig.moyasar.webhook('payment_paid', payment.id, { createdAt: new Date(now - MAX_AGE_MS - 60_000).toISOString() });
    const early = rig.moyasar.webhook('payment_paid', payment.id, { createdAt: new Date(now + MAX_AHEAD_MS + 60_000).toISOString() });
    expect(await refusal(send(old))).toBe('apps.notification_stale');
    expect(await refusal(send(early))).toBe('apps.notification_stale');
    const fresh = rig.moyasar.webhook('payment_paid', payment.id, { createdAt: new Date(now - MAX_AGE_MS + 60_000).toISOString() });
    expect(await refusal(send(fresh))).toBe('no refusal');
  });

  it('does not trust what the notification says about the money: the amount comes from the provider, not from the body', async () => {
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const note = rig.moyasar.webhook('payment_paid', payment.id);
    const lying = { ...note, body: new TextEncoder().encode(new TextDecoder().decode(note.body).replace('"status":"paid"', '"status":"paid","amount":1')) };
    await send(lying);
    await rig.composition.apps.runDue();
    const hold = await holdRow(rig, started.orderId);
    expect(hold.status).toBe('paid');
    expect(BigInt(hold.amount_minor)).toBe(started.totalMinor);
  });

  it('says not found for an app the store has not installed, or one that does not exist', async () => {
    const apps = rig.composition.apps;
    const note = rig.moyasar.webhook('payment_paid', 'pay_x');
    expect(await refusal(apps.receive({ storeId: rig.shop.storeId, appId: 'paymob', body: note.body, headers: note.headers }))).toBe('apps.not_found');
    expect(await refusal(apps.receive({ storeId: rig.shop.storeId, appId: 'ghost', body: note.body, headers: note.headers }))).toBe('apps.not_found');
    expect(await refusal(apps.receive({ storeId: 'not-a-uuid', appId: 'moyasar', body: note.body, headers: note.headers }))).toBe('apps.not_found');
  });

  it('keeps a notification whose work cannot be done yet, does it when it can, and gives up after the limit with a line in the log', async () => {
    // The base is unavailable for a while: what it is asked to apply fails.
    const state = (to: 'down' | 'up'): void => rig.composition.bindPayments(to === 'up' ? rig.payments : { ...rig.payments, applyEvent: () => Promise.reject(new Error('the base is down')) });
    const row = async (key: string): Promise<{ status: string; attempts: number }> =>
      (await rig.admin.query<{ status: string; attempts: number }>('SELECT status, attempts FROM app_inbound WHERE event_key = $1', [key])).rows[0] ?? { status: 'none', attempts: 0 };
    const start = async (): Promise<{ key: string; orderId: string }> => {
      const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
      const payment = rig.moyasar.pay(started.providerRef);
      await send(rig.moyasar.webhook('payment_paid', payment.id));
      return { key: `paid:${payment.id}`, orderId: started.orderId };
    };
    // The base cannot take it when the worker comes: the work waits, and runs when it can.
    const first = await start();
    state('down');
    await rig.composition.apps.runDue();
    expect(await row(first.key)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await hasOrder(rig, first.orderId)).toBe(false);
    await rig.admin.query("UPDATE app_inbound SET next_attempt_at = now() WHERE event_key = $1", [first.key]);
    state('up');
    await rig.composition.apps.runDue();
    expect((await row(first.key)).status).toBe('done');
    expect(await hasOrder(rig, first.orderId)).toBe(true);
    // And it does not wait forever.
    const second = await start();
    state('down');
    await rig.admin.query("UPDATE app_inbound SET attempts = $2 WHERE event_key = $1", [second.key, MAX_ATTEMPTS]);
    await rig.composition.apps.runDue();
    expect((await row(second.key)).status).toBe('failed');
    const audit = await rig.admin.query("SELECT 1 FROM audit_log WHERE store_id = $1 AND action = 'app.notification_failed'", [rig.shop.storeId]);
    expect(audit.rows).toHaveLength(1);
    state('up');
  });
});
