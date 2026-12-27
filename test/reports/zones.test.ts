// RPT-4 (spec 18.10): a day is the store's day. An order at 23:30 in Riyadh on the 1st counts on the 1st although it is the 1st
// 20:30 UTC, one at 00:30 counts on the 2nd; in a zone with a half hour, an hour bucket belongs to the day its start falls in.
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

const orders = (view: { rows: readonly Record<string, string>[] }) => Object.fromEntries(view.rows.map((r) => [r['period'], r['orders']]));

describe('the store time zone', () => {
  it('23:30 in Riyadh on the 1st is counted on the 1st, 00:30 on the 2nd', async () => {
    const shop = await kit.newShop();
    kit.at('2030-03-01T20:30:00Z'); // 23:30 in Riyadh
    await kit.place(shop);
    kit.at('2030-03-01T21:30:00Z'); // 00:30 the next day in Riyadh
    await kit.place(shop);
    const view = await kit.report(shop, 'sales', '2030-03-01', '2030-03-02');
    expect(view.timeZone).toBe('Asia/Riyadh');
    expect(orders(view)).toEqual({ '2030-03-01': '1', '2030-03-02': '1' });
    expect((await kit.report(shop, 'sales', '2030-03-01', '2030-03-01')).totals?.['orders']).toBe('1');
  });

  it('a half-hour zone puts a whole hour on the day in which it starts', async () => {
    const day = async (bucket: string) =>
      (await kit.http.h.td.db.withPlatform((tx) => sql<{ d: string }>`SELECT report_local_day(${bucket}::timestamptz, 'Asia/Kolkata')::text AS d`.execute(tx))).rows[0]?.d;
    expect(await day('2030-03-01T18:00:00Z')).toBe('2030-03-01'); // 23:30 local
    expect(await day('2030-03-01T19:00:00Z')).toBe('2030-03-02'); // 00:30 local
  });
});
