// RPT-11 (spec 18.10): the daily check counts a day of a store again from the raw tables and reports a difference by store and
// day, nothing else; events that wait for another consumer do not stop it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

describe('the daily check', () => {
  it('reports a day whose numbers differ from the raw tables, and only then', async () => {
    const shop = await kit.newShop();
    const today = new Date().toISOString();
    kit.at(today);
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    await kit.settle();
    await kit.maintenance.backfill();
    // an event no report listens to stays undone for ever, and must not keep the check from running
    await kit.admin.query(
      `INSERT INTO outbox_events (store_id, id, type, entity_type, entity_id, entity_version) VALUES ($1, gen_random_uuid(), 'product.changed', 'product', gen_random_uuid(), 1)`,
      [shop.merchant.storeId],
    );

    expect(await kit.maintenance.verify()).toEqual({ checked: 1, mismatched: 0 });
    expect(kit.mismatches).toEqual([]);

    await kit.admin.query('UPDATE report_hours SET gross = gross + 1 WHERE store_id = $1', [shop.merchant.storeId]);
    expect(await kit.maintenance.verify()).toEqual({ checked: 1, mismatched: 1 });
    expect(kit.mismatches).toHaveLength(1);
    expect(kit.mismatches[0]?.storeId).toBe(shop.merchant.storeId);
    expect(kit.mismatches[0]?.day).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });

  it('waits while events the reports listen to are not yet counted', async () => {
    const shop = await kit.newShop();
    await kit.maintenance.backfill();
    kit.at(new Date().toISOString());
    await kit.place(shop);
    const before = kit.mismatches.length;
    await kit.maintenance.verify();
    expect(kit.mismatches.filter((m, i) => i >= before && m.storeId === shop.merchant.storeId)).toEqual([]);
    await kit.settle();
  });
});
