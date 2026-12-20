// NTF-1: an order made while the mail service is down succeeds, the mail is sent when the service
// comes back, and an event delivered twice sends ONE mail (a unique key per notification, kept by
// the database). Spec 14: shopper mails only when the shopper gave an address; Arabic and English
// by the store's language; a mail failure never fails the order.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent } from '../../src/kernel/events/index.ts';
import { HOUR_MS, createNotifyRig, type NotifyRig } from './kit.ts';

let rig: NotifyRig;

beforeAll(async () => {
  rig = await createNotifyRig();
});
afterAll(async () => {
  await rig.orders.catalog.stores.td.drop();
});

const admin = (): NotifyRig['orders']['admin'] => rig.orders.admin;

async function mailRows(entityId: string): Promise<{ kind: string; status: string; to_address: string; attempts: number }[]> {
  const r = await admin().query<{ kind: string; status: string; to_address: string; attempts: number }>(
    'SELECT kind, status, to_address, attempts FROM notification_mails WHERE entity_id = $1 ORDER BY kind',
    [entityId],
  );
  return r.rows;
}

describe('NTF-1: mail from events, at least once, never twice', () => {
  it('an order placed while mail is down succeeds, and the merchant is mailed when mail comes back', async () => {
    rig.mailer.down = true;
    const placed = await rig.place();
    expect(placed.status).toBe('pending_confirmation');
    await rig.pump();
    expect(rig.mailer.sent).toHaveLength(0);
    expect(await mailRows(placed.orderId)).toEqual([{ kind: 'new_order', status: 'pending', to_address: rig.ownerEmail, attempts: 1 }]);

    rig.mailer.down = false;
    // Not before the retry time: a mail service that just failed is not hammered.
    await rig.notifications.worker.sendDue();
    expect(rig.mailer.sent).toHaveLength(0);
    rig.orders.advance(HOUR_MS / 30);
    await rig.notifications.worker.sendDue();
    expect(rig.mailer.sent).toHaveLength(1);
    expect(rig.mailer.sent[0]).toMatchObject({ to: rig.ownerEmail, kind: 'new_order', locale: 'ar' });
    expect(rig.mailer.sent[0]?.subject).toContain(String(placed.number));
    expect(await mailRows(placed.orderId)).toEqual([{ kind: 'new_order', status: 'sent', to_address: rig.ownerEmail, attempts: 1 }]);

    // Sent once is sent for good.
    rig.orders.advance(HOUR_MS);
    await rig.pump();
    expect(rig.mailer.sent).toHaveLength(1);
  });

  it('an event delivered twice sends one mail', async () => {
    const before = rig.mailer.sent.length;
    const placed = await rig.place();
    const event = {
      id: randomUUID(),
      storeId: rig.orders.shop.storeId,
      type: 'order.created',
      entityType: 'order',
      entityId: placed.orderId,
      entityVersion: 1,
      payload: {},
      attempt: 1,
    };
    const db = rig.orders.catalog.stores.td.db;
    for (let delivery = 0; delivery < 2; delivery += 1) {
      await db.withStore(event.storeId, (tx) => rig.notifications.consumer.handle({ tx, event }));
    }
    expect(await mailRows(placed.orderId)).toHaveLength(1);
    await rig.pump();
    await rig.pump();
    expect(rig.mailer.sent.length - before).toBe(1);
  });

  it('the database itself refuses a second row with the same key', async () => {
    const placed = await rig.place();
    await rig.pump();
    const key = await admin().query<{ idempotency_key: string; store_id: string }>(
      'SELECT idempotency_key, store_id FROM notification_mails WHERE entity_id = $1',
      [placed.orderId],
    );
    const row = key.rows[0];
    if (row === undefined) throw new Error('no mail row');
    await expect(
      admin().query(
        `INSERT INTO notification_mails (store_id, id, idempotency_key, kind, recipient, entity_type, entity_id, locale, to_address, params, created_at, next_attempt_at)
         VALUES ($1, $2, $3, 'new_order', 'merchant', 'order', $4, 'ar', 'x@example.com', '{}', now(), now())`,
        [row.store_id, randomUUID(), row.idempotency_key, placed.orderId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('the same event delivered twice by the outbox itself is also one mail', async () => {
    const before = rig.mailer.sent.length;
    const placed = await rig.place();
    // A second outbox row for the same entity and version: a writer that repeated itself.
    await rig.orders.catalog.stores.td.db.withStore(rig.orders.shop.storeId, (tx) =>
      appendEvent(tx, { type: 'order.created', entityType: 'order', entityId: placed.orderId, entityVersion: 1, payload: { channel: 'online_store' } }),
    );
    await rig.pump();
    expect(await mailRows(placed.orderId)).toHaveLength(1);
    expect(rig.mailer.sent.length - before).toBe(1);
  });

  it('a mail that keeps failing ends dead, and the order and other mail are not touched', async () => {
    rig.mailer.down = true;
    const placed = await rig.place();
    await rig.dispatcher.runOnce();
    for (let i = 0; i < 12; i += 1) {
      rig.orders.advance(2 * HOUR_MS);
      await rig.notifications.worker.sendDue();
    }
    const rows = await mailRows(placed.orderId);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.status).toBe('dead');
    rig.mailer.down = false;
    const other = await rig.place();
    await rig.pump();
    expect((await mailRows(other.orderId))[0]?.status).toBe('sent');
  });
});

describe('the shopper is mailed only when the shopper gave an address', () => {
  it('confirmation and later changes go to the shopper, in the language of the order', async () => {
    const placed = await rig.place({ email: 'shopper@example.com', language: 'en' });
    await rig.pump();
    expect((await mailRows(placed.orderId)).map((r) => r.kind)).toEqual(['new_order']);

    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'confirm' });
    await rig.pump();
    const confirmed = rig.mailer.sent.filter((m) => m.to === 'shopper@example.com');
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]).toMatchObject({ kind: 'order_confirmed', locale: 'en' });
    expect(confirmed[0]?.subject).toMatch(/confirmed/iu);

    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'cancel' });
    await rig.pump();
    const all = rig.mailer.sent.filter((m) => m.to === 'shopper@example.com');
    expect(all.map((m) => m.kind)).toEqual(['order_confirmed', 'order_updated']);
  });

  it('an order with no address sends the shopper nothing, and the order still works', async () => {
    const placed = await rig.place({ language: 'ar' });
    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'confirm' });
    await rig.pump();
    const r = await admin().query<{ kind: string }>("SELECT kind FROM notification_mails WHERE entity_id = $1 AND recipient = 'shopper'", [placed.orderId]);
    expect(r.rows).toEqual([]);
  });

  it('writes the merchant mail in Arabic when the store speaks Arabic, and the shopper mail in the order language', async () => {
    const placed = await rig.place({ email: 'ar@example.com', language: 'ar' });
    await rig.orders.orders.perform(rig.orders.owner, placed.orderId, { action: 'confirm' });
    await rig.pump();
    const mail = rig.mailer.sent.find((m) => m.to === 'ar@example.com');
    expect(mail?.locale).toBe('ar');
    expect(mail?.subject).toMatch(/[؀-ۿ]/u);
    expect(mail?.text).toContain(String(placed.number));
  });
});
