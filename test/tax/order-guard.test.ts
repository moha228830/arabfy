// TAX-6, TAX-7: what the database keeps of an order's tax. The new invariant total = subtotal - discount + delivery + cod_fee +
// tax_added holds for every row (an old row has tax zero), the parts of the tax add up, and none of it changes after the order.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

interface Row {
  readonly total_minor: string;
  readonly subtotal_minor: string;
  readonly delivery_minor: string;
  readonly cod_fee_minor: string;
  readonly tax_registered: boolean;
  readonly tax_minor: string;
  readonly tax_added_minor: string;
  readonly tax_lines_minor: string;
  readonly tax_delivery_minor: string;
  readonly tax_cod_fee_minor: string;
  readonly tax_rate: string;
  readonly tax_inclusive: boolean;
  readonly tax_number: string;
  readonly seller_name_ar: string;
}
const COLUMNS = `total_minor::text, subtotal_minor::text, delivery_minor::text, cod_fee_minor::text, tax_registered, tax_minor::text, tax_added_minor::text,
  tax_lines_minor::text, tax_delivery_minor::text, tax_cod_fee_minor::text, tax_rate, tax_inclusive, tax_number, seller_name_ar`;
const orderRow = async (id: string): Promise<Row> => {
  const row = await kit.row<Row>(`SELECT ${COLUMNS} FROM orders WHERE id = $1`, [id]);
  if (row === undefined) throw new Error('no such order');
  return row;
};

/** Runs `fn` in a transaction of the database owner that is always rolled back (the other triggers of orders are off: they are not under test). */
async function scratch(storeId: string, fn: (run: (text: string, params?: unknown[]) => Promise<unknown>) => Promise<void>): Promise<void> {
  const client = await kit.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE orders DISABLE TRIGGER USER');
    await client.query('ALTER TABLE orders ENABLE TRIGGER orders_tax_lines_check');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    await fn((text, params) => client.query(text, params));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

/** A copy of an order's row, as a new order, with these columns changed. */
const copyOf = (id: string, changes: string): string[] => [
  'CREATE TEMP TABLE copy_of AS SELECT * FROM orders WHERE id = ' + `'${id}'`,
  `UPDATE copy_of SET id = gen_random_uuid(), number = number + 1000000, tracking_token = gen_random_uuid()::text, ${changes}`,
  'INSERT INTO orders SELECT * FROM copy_of',
];

describe('TAX-6: the order keeps the tax it was priced with', () => {
  it('inclusive prices: the tax is inside the price and the total is the price (no cash fee, free delivery)', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const placed = await kit.place(shop, {});
    const row = await orderRow(placed.orderId);
    expect(row).toMatchObject({ tax_registered: true, tax_inclusive: true, tax_rate: '15', tax_number: '300000000000003', tax_added_minor: '0', total_minor: '10000' });
    // 10000 * 15 / 115 = 1304.35 -> 1304
    expect(row.tax_minor).toBe('1304');
    expect(row.tax_lines_minor).toBe('1304');
    expect(row.seller_name_ar).toBe('مؤسسة النور للتجارة');
  });

  it('exclusive prices: the tax is added to the total, on the lines, the delivery and the cash fee', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false, deliveryMinor: 2000n, codFeeMinor: 1000n });
    const placed = await kit.place(shop, {});
    const row = await orderRow(placed.orderId);
    const lineTax = 1500n;
    const deliveryTax = 300n;
    const codTax = 150n;
    expect(row.cod_fee_minor).toBe('1000');
    expect(row.tax_lines_minor).toBe(lineTax.toString());
    expect(row.tax_delivery_minor).toBe(deliveryTax.toString());
    expect(row.tax_cod_fee_minor).toBe(codTax.toString());
    expect(row.tax_added_minor).toBe((lineTax + deliveryTax + codTax).toString());
    expect(BigInt(row.total_minor)).toBe(BigInt(row.subtotal_minor) + BigInt(row.delivery_minor) + BigInt(row.cod_fee_minor) + lineTax + deliveryTax + codTax);
  });

  it('refuses a new order whose total breaks the invariant', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false });
    const placed = await kit.place(shop, {});
    await scratch(shop.merchant.storeId, async (run) => {
      const [make, change, insert] = copyOf(placed.orderId, 'total_minor = total_minor + 1');
      await run(make ?? '');
      await run(change ?? '');
      await expect(run(insert ?? '')).rejects.toThrow(/orders_money_check/u);
    });
  });

  it('refuses tax that does not add up (parts against the whole, added against inclusive)', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const placed = await kit.place(shop, {});
    await scratch(shop.merchant.storeId, async (run) => {
      const [make, change, insert] = copyOf(placed.orderId, 'tax_minor = tax_minor + 1');
      await run(make ?? '');
      await run(change ?? '');
      await expect(run(insert ?? '')).rejects.toThrow(/orders_tax_check/u);
    });
    await scratch(shop.merchant.storeId, async (run) => {
      // inclusive prices add nothing to the total
      const [make, change, insert] = copyOf(placed.orderId, 'tax_added_minor = tax_minor, total_minor = total_minor + tax_minor');
      await run(make ?? '');
      await run(change ?? '');
      await expect(run(insert ?? '')).rejects.toThrow(/orders_tax_check/u);
    });
  });

  it('refuses an order whose lines do not carry the tax the order says, at the end of the transaction', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const placed = await kit.place(shop, {});
    await scratch(shop.merchant.storeId, async (run) => {
      await run('SET CONSTRAINTS ALL IMMEDIATE');
      const [make, change, insert] = copyOf(placed.orderId, 'tax_lines_minor = tax_lines_minor + 1, tax_minor = tax_minor + 1');
      await run(make ?? '');
      await run(change ?? '');
      await expect(run(insert ?? '')).rejects.toThrow(/orders\.tax_lines_mismatch/u);
    });
  });

  it('keeps an order of a registered store from claiming an unregistered one has tax, and an unregistered one from carrying any', async () => {
    const shop = await kit.newShop({});
    const placed = await kit.place(shop, {});
    await scratch(shop.merchant.storeId, async (run) => {
      const [make, change, insert] = copyOf(placed.orderId, "tax_minor = 5, tax_lines_minor = 5, tax_added_minor = 0, tax_rate = '15'");
      await run(make ?? '');
      await run(change ?? '');
      await expect(run(insert ?? '')).rejects.toThrow(/orders_tax_check/u);
    });
  });

  it('does not let the frozen tax change after the order is made', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const placed = await kit.place(shop, {});
    for (const change of ['tax_rate = \'1\'', 'tax_minor = 0, tax_lines_minor = 0', 'tax_inclusive = false', "seller_name_ar = 'غيره'", "tax_number = '300000000000011'", 'tax_registered = false']) {
      await expect(kit.admin.query(`UPDATE orders SET ${change} WHERE id = $1`, [placed.orderId])).rejects.toThrow(/orders\.immutable|check|violat/u);
    }
    expect((await orderRow(placed.orderId)).tax_minor).toBe('1304');
  });

  it('keeps an old row (tax zero) valid under the new rules, and the old totals still hold', async () => {
    const shop = await kit.newShop({});
    const placed = await kit.place(shop, {});
    const row = await orderRow(placed.orderId);
    expect(BigInt(row.total_minor)).toBe(BigInt(row.subtotal_minor) + BigInt(row.delivery_minor) + BigInt(row.cod_fee_minor));
    await kit.pay(shop, placed.orderId);
    expect((await kit.orders.getOrder(shop.merchant.actor, placed.orderId)).paymentStatus).toBe('collected');
  });
});

describe('TAX-7: a store that is not registered', () => {
  it('prices with no tax and issues no invoice, even when its order is paid', async () => {
    const shop = await kit.newShop({});
    const placed = await kit.place(shop, {});
    expect(await orderRow(placed.orderId)).toMatchObject({ tax_registered: false, tax_minor: '0', tax_added_minor: '0', tax_rate: '0', tax_number: '', total_minor: '10000' });
    await kit.pay(shop, placed.orderId);
    expect(await kit.rows('SELECT 1 FROM invoices WHERE order_id = $1', [placed.orderId])).toHaveLength(0);
    const view = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
    expect(view.tax).toBeUndefined();
    expect(view.lines[0]?.tax).toBeUndefined();
  });

  it('a store registered after the order was placed does not tax that order, and gives it no invoice', async () => {
    const shop = await kit.newShop({});
    const placed = await kit.place(shop, {});
    await kit.tax.saveSettings(shop.merchant.actor, { registered: true, country: 'SA', taxNumber: '300000000000003', rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true, sellerNameAr: 'متجر', sellerNameEn: '', sellerAddressAr: 'الرياض', sellerAddressEn: '' });
    await kit.pay(shop, placed.orderId);
    expect((await orderRow(placed.orderId)).tax_minor).toBe('0');
    expect(await kit.rows('SELECT 1 FROM invoices WHERE order_id = $1', [placed.orderId])).toHaveLength(0);
  });
});
