// INV-2: a store's invoice numbers have no hole: not under many orders at once, and not across a transaction that rolls back.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const seqs = async (storeId: string, table: 'invoices' | 'credit_notes'): Promise<number[]> =>
  (await kit.rows<{ s: string }>(`SELECT seq::text AS s FROM ${table} WHERE store_id = $1 ORDER BY seq`, [storeId])).map((r) => Number(r.s));

describe('INV-2: gapless numbers', () => {
  it('twelve orders paid at the same time are numbered 1 to 12 with no hole and no repeat', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await Promise.all(Array.from({ length: 12 }, () => kit.place(shop)));
    await Promise.all(placed.map((p) => kit.pay(shop, p.orderId)));
    expect(await seqs(shop.merchant.storeId, 'invoices')).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    const numbers = await kit.rows<{ number: string }>('SELECT number FROM invoices WHERE store_id = $1 ORDER BY seq', [shop.merchant.storeId]);
    expect(numbers.map((n) => n.number)).toEqual(Array.from({ length: 12 }, (_, i) => `INV-${String(i + 1).padStart(6, '0')}`));
  });

  it('a transaction that takes a number and rolls back gives it back', async () => {
    const shop = await kit.newShop({ registered: true });
    const first = await kit.place(shop);
    await kit.pay(shop, first.orderId);
    const client = await kit.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.merchant.storeId]);
      const taken = await client.query<{ n: string }>("SELECT tax_next_number($1::uuid, 'invoice')::text AS n", [shop.merchant.storeId]);
      expect(taken.rows[0]?.n).toBe('2');
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
    const second = await kit.place(shop);
    await kit.pay(shop, second.orderId);
    expect(await seqs(shop.merchant.storeId, 'invoices')).toEqual([1, 2]);
  });

  it('each store counts its own, and credit notes have a sequence of their own', async () => {
    const a = await kit.newShop({ registered: true });
    const b = await kit.newShop({ registered: true });
    const pa = await kit.place(a);
    const pb = await kit.place(b);
    await kit.pay(a, pa.orderId);
    await kit.pay(b, pb.orderId);
    expect(await seqs(a.merchant.storeId, 'invoices')).toEqual([1]);
    expect(await seqs(b.merchant.storeId, 'invoices')).toEqual([1]);
    expect(await seqs(a.merchant.storeId, 'credit_notes')).toEqual([]);
  });

  it('refuses a number that is not the counter\'s (the check ties the number to its sequence)', async () => {
    const shop = await kit.newShop({ registered: true });
    const placed = await kit.place(shop);
    await kit.pay(shop, placed.orderId);
    const client = await kit.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.merchant.storeId]);
      await client.query('ALTER TABLE invoices DISABLE TRIGGER USER');
      await expect(
        client.query("INSERT INTO invoices SELECT store_id, gen_random_uuid(), 9, 'INV-000001', order_id, order_number, issued_at, currency, payment_method, country, tax_number, seller_name_ar, seller_name_en, seller_address_ar, seller_address_en, buyer_name, buyer_phone, buyer_address, rate, inclusive, lines, subtotal_minor, discount_minor, delivery_minor, delivery_tax_minor, cod_fee_minor, cod_fee_tax_minor, tax_minor, tax_added_minor, total_minor FROM invoices WHERE store_id = $1", [shop.merchant.storeId]),
      ).rejects.toThrow(/invoices_number_check/u);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
