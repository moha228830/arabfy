// Migration 0016 as the database itself enforces it, whatever the code does
// (spec 7.1, 10.1): row level security on every table, the coupon rules, the
// one-redemption-per-order key, money never below zero.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foreignKeyProblems, isolationProblems } from '../support/catalog-scan.ts';
import { createCheckoutRig, makeVariant, seedCoupon, seedZone, type CheckoutRig, type CheckoutShop } from './kit.ts';

let rig: CheckoutRig;
let shop: CheckoutShop;

beforeAll(async () => {
  rig = await createCheckoutRig();
  shop = await rig.newShop();
});

afterAll(async () => {
  await rig.close();
});

const TABLES = ['checkout_settings', 'delivery_zones', 'coupons', 'coupon_redemptions', 'carts', 'cart_lines'] as const;

function insertCoupon(kind: string, percent: string | null, amount: string | null): Promise<unknown> {
  return admin().query('INSERT INTO coupons (store_id, id, code, kind, percent, amount) VALUES ($1, $2, $3, $4, $5, $6)', [shop.storeId, randomUUID(), randomUUID().slice(0, 8), kind, percent, amount]);
}

function redeemCoupon(store: string, couponId: string, orderId: string): Promise<unknown> {
  return admin().query('INSERT INTO coupon_redemptions (store_id, order_id, coupon_id, discount_amount, held_at) VALUES ($1, $2, $3, 0, now())', [store, orderId, couponId]);
}

function admin(): Pool {
  return rig.catalog.stores.td.admin;
}

describe('row level security (TEN-1)', () => {
  it('leaves no table of migration 0016 without forced row level security, a policy, or with a nullable store_id, and no foreign key without store_id (TEN-3, TEN-7)', async () => {
    expect(await isolationProblems(admin())).toEqual([]);
    expect(await foreignKeyProblems(admin())).toEqual([]);
  });

  it('shows a connection with no store nothing of any checkout table, and no error', async () => {
    await seedZone(rig, await rig.newShop(), { feeMinor: 1n });
    await seedZone(rig, shop, { feeMinor: 1n });
    await seedCoupon(rig, shop, { code: 'RLS', kind: 'percent', percent: '1' });
    const pool = rig.catalog.stores.td.rawPool('arabfy_app');
    for (const table of TABLES) {
      const r = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table}`);
      expect(r.rows[0]?.n, table).toBe('0');
    }
  });

  it('shows a store only its own rows', async () => {
    const other = await rig.newShop();
    await seedZone(rig, other, { feeMinor: 7n });
    const mine = await rig.inTransaction(shop, async (tx) => {
      return (await sql<{ store_id: string }>`SELECT store_id FROM delivery_zones`.execute(tx)).rows;
    });
    expect(mine.length).toBeGreaterThan(0);
    for (const row of mine) expect(row.store_id).toBe(shop.storeId);
  });
});

describe('what the tables refuse', () => {
  it('a coupon with both a percent and an amount, with neither, or out of range', async () => {
    await expect(insertCoupon('percent', '10', '100')).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('percent', null, null)).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('percent', '0', null)).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('percent', '100.0001', null)).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('fixed', null, '0')).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('fixed', '5', '100')).rejects.toMatchObject({ constraint: 'coupons_value_check' });
    await expect(insertCoupon('bogo', '5', null)).rejects.toMatchObject({ constraint: 'coupons_kind_check' });
    await insertCoupon('percent', '100', null);
    await insertCoupon('fixed', null, '1');
  });

  it('a code that differs only in case, or has spaces around it', async () => {
    await seedCoupon(rig, shop, { code: 'CaseSensitive?', kind: 'percent', percent: '1' });
    await expect(seedCoupon(rig, shop, { code: 'casesensitive?', kind: 'percent', percent: '1' })).rejects.toMatchObject({ constraint: 'coupons_code_key' });
    await expect(seedCoupon(rig, shop, { code: ' padded', kind: 'percent', percent: '1' })).rejects.toMatchObject({ constraint: 'coupons_code_check' });
  });

  it('two redemptions for one order, and a redemption of a coupon of another store', async () => {
    const coupon = await seedCoupon(rig, shop, { code: 'ONE-ORDER', kind: 'percent', percent: '1' });
    const order = randomUUID();
    await redeemCoupon(shop.storeId, coupon, order);
    await expect(redeemCoupon(shop.storeId, coupon, order)).rejects.toMatchObject({ constraint: 'coupon_redemptions_pkey' });
    const other = await rig.newShop();
    await expect(redeemCoupon(other.storeId, coupon, randomUUID())).rejects.toMatchObject({ constraint: 'coupon_redemptions_coupon_fkey' });
  });

  it('negative money', async () => {
    await expect(admin().query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount) VALUES ($1, $2, $3, -1)', [shop.storeId, randomUUID(), 'x'])).rejects.toMatchObject({ constraint: 'delivery_zones_fee_check' });
    await expect(admin().query('INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, free_threshold) VALUES ($1, $2, $3, 0, -1)', [shop.storeId, randomUUID(), 'x'])).rejects.toMatchObject({ constraint: 'delivery_zones_threshold_check' });
    await expect(admin().query('INSERT INTO checkout_settings (store_id, cod_fee_amount) VALUES ($1, -5)', [shop.storeId])).rejects.toMatchObject({ constraint: 'checkout_settings_cod_fee_check' });
  });

  it('a cart token stored as itself instead of its hash, and a cart line of zero', async () => {
    await expect(admin().query('INSERT INTO carts (store_id, id, token_hash) VALUES ($1, $2, $3)', [shop.storeId, randomUUID(), 'AAAAAAAAAAAAAAAAAAAAAA'])).rejects.toMatchObject({ constraint: 'carts_token_hash_check' });
    const variant = await makeVariant(rig, shop, { priceMinor: 100n });
    const cart = randomUUID();
    await admin().query('INSERT INTO carts (store_id, id, token_hash) VALUES ($1, $2, $3)', [shop.storeId, cart, 'a'.repeat(64)]);
    await expect(admin().query('INSERT INTO cart_lines (store_id, cart_id, variant_id, quantity) VALUES ($1, $2, $3, 0)', [shop.storeId, cart, variant.variantId])).rejects.toMatchObject({ constraint: 'cart_lines_quantity_check' });
  });
});
