// RPT-10 (spec 18.10): the aggregates of a store that existed before are built from the raw tables, a page at a time, from where it
// stopped; a new version of the definition builds them again; the result is what the events would have made.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMaintenance } from '../../src/modules/reports/index.ts';
import { createPostgresMaintenance } from '../../src/modules/reports/infra/postgres-aggregate.ts';
import { createReportKit, type ReportKit } from './kit.ts';
import { aggregatesOf } from './snapshot.ts';

let kit: ReportKit;
beforeAll(async () => {
  kit = await createReportKit();
});
afterAll(async () => {
  await kit.close();
});

const paged = (version: number) => createMaintenance({ repository: createPostgresMaintenance(kit.http.h.td.db), mismatch: () => undefined, pageSize: 2, version });
const state = (storeId: string) => kit.row<{ cursor_number: string; done: boolean }>('SELECT cursor_number::text, backfilled_at IS NOT NULL AS done FROM report_state WHERE store_id = $1', [storeId]);

describe('the backfill', () => {
  it('builds in pages from where it stopped, and a new version builds again', async () => {
    const shop = await kit.newShop({ registered: true });
    for (let i = 0; i < 5; i += 1) {
      const placed = await kit.place(shop, { quantity: i + 1 });
      if (i % 2 === 0) await kit.pay(shop, placed.orderId);
    }
    await kit.settle();
    const counted = await aggregatesOf(kit, shop);
    expect(counted['report_hours']).not.toEqual([]);
    // as a store from before the reports: nothing counted and no record of having been
    for (const table of ['report_hours', 'report_method_hours', 'report_carrier_hours', 'report_tax_hours', 'report_items', 'report_order_facts', 'report_state']) {
      await kit.admin.query(`DELETE FROM ${table} WHERE store_id = $1`, [shop.merchant.storeId]);
    }

    expect(await paged(1).backfill(1)).toBe(1);
    expect(await state(shop.merchant.storeId)).toMatchObject({ done: false });
    expect((await state(shop.merchant.storeId))?.cursor_number).not.toBe('0');
    while ((await state(shop.merchant.storeId))?.done !== true) await paged(1).backfill(1);
    expect(await aggregatesOf(kit, shop)).toEqual(counted);
    expect(await paged(1).backfill()).toBe(0);

    await kit.admin.query('UPDATE report_hours SET gross = gross + 7 WHERE store_id = $1', [shop.merchant.storeId]);
    expect(await paged(2).backfill()).toBeGreaterThan(0);
    expect(await aggregatesOf(kit, shop)).toEqual(counted);
  });
});

describe('a store that cannot be built', () => {
  it('does not hold back the stores after it, and its failure is still raised', async () => {
    const built: string[] = [];
    const maintenance = createMaintenance({
      repository: {
        unfinished: () => Promise.resolve(['broken', 'fine']),
        backfillPage: (storeId) => (storeId === 'broken' ? Promise.reject(new Error('this store cannot be counted')) : Promise.resolve(built.push(storeId) > 0)),
        sample: () => Promise.resolve([]),
        checkDay: () => Promise.resolve(undefined),
      },
      mismatch: () => undefined,
    });
    await expect(maintenance.backfill()).rejects.toThrow('this store cannot be counted');
    expect(built).toEqual(['fine']);
  });
});
