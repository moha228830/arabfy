// Item 12 (spec 13.5, 18): the admin's metrics screen. Stores (new, active, pending review), orders and the value
// placed per day for 30 days PER CURRENCY (never summed across currencies), the AI spend today against the
// platform's daily cut-off, the stores at or over their monthly order allowance, and the build success rate.
// Cheap and without PII: counts, ids, store names, currency codes.
import { readFile } from 'node:fs/promises';
import type { QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, createOrdersRig, makeShop, makeVariant, place, type OrdersRig } from '../orders/kit.ts';
import { createAdminRigOn, signInAdmin, type AdminRig, type SignedIn } from './kit.ts';

const DEFAULT_CAP = 1_000_000_000n;
let orders: OrdersRig;
let rig: AdminRig;
let admin: SignedIn;
const principal = () => admin.account.principal;
const sql = <T extends QueryResultRow = QueryResultRow>(text: string, values: unknown[] = []) => orders.admin.query<T>(text, values);

beforeAll(async () => {
  orders = await createOrdersRig();
  rig = createAdminRigOn(orders.catalog.stores, DEFAULT_CAP);
  admin = await signInAdmin(rig);
});
afterAll(async () => {
  await closeRig(orders);
});

describe('orders and sales per day', () => {
  it('counts what each store placed per day in its own currency, and never sums two currencies', async () => {
    const riyal = await makeShop(orders.catalog);
    const dinar = await makeShop(orders.catalog);
    await sql("UPDATE stores SET currency = 'KWD' WHERE id = $1", [dinar.storeId]);
    const riyalVariant = await makeVariant(orders, { shop: riyal, stock: 10 });
    const dinarVariant = await makeVariant(orders, { shop: dinar, stock: 10 });
    await place(orders, { variantId: riyalVariant, storeId: riyal.storeId });
    await place(orders, { variantId: riyalVariant, storeId: riyal.storeId, quantity: 2 });
    await place(orders, { variantId: dinarVariant, storeId: dinar.storeId, phone: '51234567' });

    const metrics = await rig.admin.metrics(principal());
    const sums = await sql<{ currency: string; orders: number; total: string }>("SELECT currency, count(*)::int AS orders, sum(total_minor)::text AS total FROM orders WHERE store_id = ANY ($1::uuid[]) GROUP BY currency ORDER BY currency", [[riyal.storeId, dinar.storeId]]);
    expect(sums.rows.map((r) => r.currency)).toEqual(['KWD', 'SAR']);
    const day = '2027-01-10';
    for (const row of sums.rows) {
      const found = metrics.daily.filter((d) => d.day === day && d.currency === row.currency);
      expect(found, row.currency).toEqual([{ day, currency: row.currency, orders: row.orders, totalMinor: row.total }]);
    }
    expect(new Set(metrics.daily.map((d) => d.currency))).toEqual(new Set(['KWD', 'SAR']));
    expect(metrics.totals.map((t) => t.currency).toSorted()).toEqual(['KWD', 'SAR']);
  });

  it('is rebuilt from the orders that exist by the migration\'s own backfill, run as the migrator under row level security', async () => {
    const shop = await makeShop(orders.catalog);
    const variant = await makeVariant(orders, { shop, stock: 10 });
    await place(orders, { variantId: variant, storeId: shop.storeId });
    await place(orders, { variantId: variant, storeId: shop.storeId, quantity: 3 });
    const before = await sql('SELECT store_id, day::text, currency, orders, total_minor::text FROM store_sales_daily ORDER BY store_id, day, currency');
    expect(before.rows.length).toBeGreaterThan(0);
    const text = await readFile(new URL('../../db/migrations/0035_admin_complete.sql', import.meta.url), 'utf8');
    const backfill = /DO \$\$[\s\S]*?\$\$;/u.exec(text)?.[0];
    expect(backfill).toBeDefined();
    await sql('TRUNCATE store_sales_daily');
    await orders.catalog.stores.td.asMigrator(backfill ?? '');
    const after = await sql('SELECT store_id, day::text, currency, orders, total_minor::text FROM store_sales_daily ORDER BY store_id, day, currency');
    expect(after.rows).toEqual(before.rows);
  });

  it('shows 30 days and no more, and nothing that names a shopper', async () => {
    const shop = await makeShop(orders.catalog);
    await sql("INSERT INTO store_sales_daily (store_id, day, currency, orders, total_minor) VALUES ($1, '2026-11-01', 'SAR', 4, 4000), ($1, '2026-12-12', 'SAR', 1, 500)", [shop.storeId]);
    const metrics = await rig.admin.metrics(principal());
    expect(metrics.daily.some((d) => d.day === '2026-11-01')).toBe(false);
    expect(metrics.daily.some((d) => d.day === '2026-12-12')).toBe(true);
    const text = JSON.stringify(metrics);
    expect(text).not.toMatch(/\+\d{8,}|@|contact|phone/iu);
  });
});

describe('stores', () => {
  it('counts the new, the active and those waiting for review', async () => {
    const before = await rig.admin.metrics(principal());
    const shop = await makeShop(orders.catalog);
    await sql("UPDATE stores SET status = 'active' WHERE id = $1", [shop.storeId]);
    await makeShop(orders.catalog);
    const after = await rig.admin.metrics(principal());
    expect(after.stores.active - before.stores.active).toBe(1);
    expect(after.stores.pendingReview - before.stores.pendingReview).toBe(1);
    expect(after.stores.newLast7 - before.stores.newLast7).toBe(2);
    expect(after.stores.newLast30 - before.stores.newLast30).toBe(2);
  });
});

describe('the monthly allowance', () => {
  it('lists the stores at 80% or more of it, the nearest first, with their names and no one else', async () => {
    await sql("UPDATE plans SET max_orders = 10 WHERE code = 'starter'");
    const near = await makeShop(orders.catalog);
    const over = await makeShop(orders.catalog);
    const calm = await makeShop(orders.catalog);
    for (const [shop, n] of [[near, 8], [over, 11], [calm, 3]] as const) {
      const variant = await makeVariant(orders, { shop, stock: 50 });
      for (let i = 0; i < n; i += 1) await place(orders, { variantId: variant, storeId: shop.storeId });
    }
    const metrics = await rig.admin.metrics(principal());
    const mine = metrics.nearAllowance.filter((s) => [near.storeId, over.storeId, calm.storeId].includes(s.storeId));
    expect(mine.map((s) => [s.storeId, s.used, s.allowance])).toEqual([[over.storeId, 11, 10], [near.storeId, 8, 10]]);
    expect(mine[0]?.storeName).toBeTruthy();
    expect(mine[0]?.percent).toBe(110);
  });
});

describe('the AI spend and the cut-off', () => {
  it('shows today\'s spend against the cut-off, the configured default until an admin sets one, and then theirs', async () => {
    const first = await rig.admin.metrics(principal());
    expect(first.ai).toMatchObject({ capMicroUsd: DEFAULT_CAP.toString(), capIsDefault: true });
    await rig.admin.setDailyCap(principal(), 5_000_000n);
    const next = await rig.admin.metrics(principal());
    expect(next.ai).toMatchObject({ capMicroUsd: '5000000', capIsDefault: false });
    expect(next.ai.todayMicroUsd).toBe((await rig.admin.usage(principal())).todayMicroUsd);
  });
});

describe('the build success rate', () => {
  it('is what the background check last measured, and says when there is nothing yet', async () => {
    expect((await rig.admin.metrics(principal())).buildSuccess).toEqual({ ratePermille: undefined, sample: 0, firing: false });
    await sql("INSERT INTO platform_alerts (key, alert_id, firing, version, value_permille, sample, since, checked_at) VALUES ('build_success', gen_random_uuid(), true, 1, 850, 40, now(), now())");
    expect((await rig.admin.metrics(principal())).buildSuccess).toEqual({ ratePermille: 850, sample: 40, firing: true });
  });
});

describe('who may ask', () => {
  it('refuses a merchant, nobody, and a demoted admin', async () => {
    const shop = await makeShop(orders.catalog);
    await expect(rig.admin.metrics({ kind: 'account', id: shop.owner.id })).rejects.toBeDefined();
    await expect(rig.admin.metrics(undefined)).rejects.toBeDefined();
    const gone = await signInAdmin(rig);
    await sql('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [gone.account.accountId]);
    await expect(rig.admin.metrics(gone.account.principal)).rejects.toBeDefined();
  });
});
