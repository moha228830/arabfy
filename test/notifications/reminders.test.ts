// NTF-3: an order waiting for confirmation reminds the merchant after 1 hour and after 12 hours, and
// never after it was confirmed, rejected, cancelled or expired. The clock is injected; nothing sleeps.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HOUR_MS, createNotifyRig, type NotifyRig } from './kit.ts';

let rig: NotifyRig;

beforeAll(async () => {
  rig = await createNotifyRig();
  // Reminders are the point here: the settings keep an order waiting long enough to see both.
  await rig.orders.orders.updateSettings(rig.orders.owner, { confirmTimeoutHours: 48 });
});
afterAll(async () => {
  await rig.orders.catalog.stores.td.drop();
});

function remindersFor(orderNumber: number): string[] {
  return rig.mailer.sent.filter((m) => m.kind.startsWith('reminder') && m.text.includes(String(orderNumber))).map((m) => m.kind);
}

async function tick(ms: number): Promise<void> {
  rig.orders.advance(ms);
  await rig.notifications.worker.runOnce();
}

describe('NTF-3: reminders for an order waiting for confirmation', () => {
  it('reminds after 1 hour and after 12 hours, each once', async () => {
    const placed = await rig.place();
    await rig.pump();
    await tick(HOUR_MS - 60_000);
    expect(remindersFor(placed.number)).toEqual([]);
    await tick(60_000);
    expect(remindersFor(placed.number)).toEqual(['reminder_1h']);
    // Run again and again: still one.
    await tick(60_000);
    await tick(60_000);
    expect(remindersFor(placed.number)).toEqual(['reminder_1h']);
    await tick(10 * HOUR_MS);
    expect(remindersFor(placed.number)).toEqual(['reminder_1h']);
    await tick(HOUR_MS);
    expect(remindersFor(placed.number)).toEqual(['reminder_1h', 'reminder_12h']);
    await tick(20 * HOUR_MS);
    expect(remindersFor(placed.number)).toEqual(['reminder_1h', 'reminder_12h']);
  });

  it.each(['confirm', 'reject'] as const)('sends none after the order was %s-ed', async (action) => {
    const placed = await rig.place();
    await rig.pump();
    await tick(30 * 60_000);
    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action });
    await tick(30 * 60_000);
    await tick(HOUR_MS);
    await tick(12 * HOUR_MS);
    expect(remindersFor(placed.number)).toEqual([]);
  });

  it('sends none for an order that expired', async () => {
    await rig.orders.orders.updateSettings(rig.orders.owner, { confirmTimeoutHours: 6 });
    const placed = await rig.place();
    await rig.pump();
    await tick(7 * HOUR_MS);
    // The 1 hour reminder was due while it waited (mail goes out at once)...
    const during = remindersFor(placed.number);
    await rig.orders.orders.expireDue();
    await tick(HOUR_MS);
    await tick(12 * HOUR_MS);
    // ...but nothing more after it ended.
    expect(remindersFor(placed.number)).toEqual(during);
    expect(during).not.toContain('reminder_12h');
    await rig.orders.orders.updateSettings(rig.orders.owner, { confirmTimeoutHours: 48 });
  });

  it('drops a reminder still waiting in the queue when the order is confirmed meanwhile', async () => {
    const placed = await rig.place();
    await rig.pump();
    rig.mailer.down = true;
    await tick(HOUR_MS);
    expect(remindersFor(placed.number)).toEqual([]);
    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'confirm' });
    rig.mailer.down = false;
    await tick(HOUR_MS);
    expect(remindersFor(placed.number)).toEqual([]);
    const r = await rig.orders.admin.query<{ status: string }>("SELECT status FROM notification_mails WHERE entity_id = $1 AND kind = 'reminder_1h'", [placed.orderId]);
    expect(r.rows).toEqual([{ status: 'skipped' }]);
  });

  it('never reminds from one store about another store\'s order', async () => {
    const placed = await rig.place();
    await tick(2 * HOUR_MS);
    const r = await rig.orders.admin.query<{ store_id: string }>('SELECT store_id FROM notification_mails WHERE entity_id = $1', [placed.orderId]);
    expect(new Set(r.rows.map((x) => x.store_id))).toEqual(new Set([rig.orders.shop.storeId]));
  });
});
