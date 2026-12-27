// RPT-8 (spec 18.10): one store never reads another's numbers or export files, whether through the service or straight SQL.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createReportKit, type ReportKit } from './kit.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

const TABLES = ['report_hours', 'report_method_hours', 'report_carrier_hours', 'report_tax_hours', 'report_items', 'report_order_facts', 'report_state', 'report_exports'];

describe('row isolation', () => {
  it('a store sees only its own rows in every report table', async () => {
    const mine = await kit.newShop({ registered: true });
    const theirs = await kit.newShop({ registered: true });
    for (const shop of [mine, theirs]) {
      const placed = await kit.place(shop);
      await kit.pay(shop, placed.orderId);
    }
    await kit.settle();
    await kit.maintenance.backfill();
    const exported = await kit.exports.request(theirs.merchant.actor, 'sales', {});

    const view = await kit.report(mine, 'sales', '2030-01-01', '2030-01-31');
    expect(view.totals?.['orders']).toBe('1');
    for (const table of TABLES) {
      const seen = await kit.http.h.td.db.withStore(mine.merchant.storeId, (tx) => sql<{ store_id: string }>`SELECT store_id FROM ${sql.table(table)}`.execute(tx));
      expect(seen.rows.filter((r) => r.store_id !== mine.merchant.storeId), table).toEqual([]);
    }
    await expect(
      kit.http.h.td.db.withStore(mine.merchant.storeId, (tx) => sql`INSERT INTO report_state (store_id, version) VALUES (${theirs.merchant.storeId}, 9)`.execute(tx)),
    ).rejects.toThrow();
    await expect(kit.exports.latest(mine.merchant.actor, 'sales')).resolves.toBeNull();
    await expect(kit.exports.download(mine.merchant.storeId, exported.id, String(Date.parse('2031-01-01T00:00:00Z')), '0'.repeat(64))).rejects.toMatchObject({ code: 'reports.link_invalid' });
  });
});
