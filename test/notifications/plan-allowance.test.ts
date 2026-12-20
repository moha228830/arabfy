// The merchant is told when the store has used 80% and 100% of its monthly order allowance (spec 14,
// event `plan.allowance_reached`): one mail and one panel notice per threshold, in the store's language,
// each written once however often the event is delivered. A shopper is never mailed for it.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { panelMessage } from '../../src/modules/notifications/index.ts';
import { createNotifyRig, type NotifyRig } from './kit.ts';

let rig: NotifyRig;

beforeAll(async () => {
  rig = await createNotifyRig();
});
afterAll(async () => {
  await rig.orders.catalog.stores.td.drop();
});

const td = (): NotifyRig['orders']['catalog']['stores']['td'] => rig.orders.catalog.stores.td;

// Written the way the database writes it (the trigger of migration 0025): a cycleStart in ISO form is not a token, so the envelope would refuse it.
async function reach(threshold: 80 | 100, cycle: string, used: number): Promise<void> {
  const payload = { threshold, used, allowance: 100, cycleStart: '2027-01-01T00:00:00Z' };
  await td().admin.query(
    `INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version, payload, created_at, next_attempt_at)
     VALUES ($1, $2, 'plan.allowance_reached', 'order_allowance', $3, $4, $5::jsonb, now(), now())`,
    [rig.orders.shop.storeId, randomUUID(), cycle, threshold === 80 ? 1 : 2, JSON.stringify(payload)],
  );
}

describe('plan.allowance_reached', () => {
  it('mails the merchant once and writes one panel notice per threshold, and nobody else', async () => {
    const cycle = randomUUID();
    await reach(80, cycle, 80);
    await reach(100, cycle, 100);
    await rig.pump();
    const mails = await td().admin.query<{ kind: string; recipient: string; to_address: string; locale: string; params: Record<string, unknown> }>(
      "SELECT kind, recipient, to_address, locale, params FROM notification_mails WHERE entity_id = $1 ORDER BY idempotency_key",
      [cycle],
    );
    expect(mails.rows).toHaveLength(2);
    for (const row of mails.rows) expect(row).toMatchObject({ kind: 'plan_allowance', recipient: 'merchant', to_address: rig.ownerEmail });
    expect(mails.rows.map((r) => r.params['threshold'])).toEqual([80, 100]);
    const sent = rig.mailer.sent.filter((m) => m.kind === 'plan_allowance');
    expect(sent).toHaveLength(2);
    expect(sent[0]?.text).toContain('80');
    expect(sent[1]?.text).toContain('100');

    const notices = await td().admin.query<{ kind: string; params: Record<string, unknown> }>('SELECT kind, params FROM panel_notifications WHERE entity_id = $1 ORDER BY idempotency_key', [cycle]);
    expect(notices.rows.map((r) => r.kind)).toEqual(['plan_allowance', 'plan_allowance']);
    expect(notices.rows.map((r) => r.params['threshold'])).toEqual([80, 100]);
  });

  it('is written once per threshold however often the event is delivered', async () => {
    const cycle = randomUUID();
    await reach(80, cycle, 80);
    await reach(80, cycle, 81);
    await rig.pump();
    await rig.pump();
    const count = async (table: string): Promise<number> => Number((await td().admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE entity_id = $1`, [cycle])).rows[0]?.n);
    expect(await count('notification_mails')).toBe(1);
    expect(await count('panel_notifications')).toBe(1);
  });

  it('says it in Arabic and in English, with the percentage and the counts', () => {
    const params = { threshold: 80, used: 80, allowance: 100 } as const;
    const ar = panelMessage('plan_allowance', params, 'ar');
    const en = panelMessage('plan_allowance', params, 'en');
    expect(ar).toContain('80');
    expect(ar).toMatch(/[؀-ۿ]/u);
    expect(en).toContain('80');
    expect(en).toContain('100');
    expect(panelMessage('plan_allowance', { threshold: 100, used: 120, allowance: 100 }, 'en')).toMatch(/100%|100 %/u);
  });
});
