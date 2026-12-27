// INV-7, INV-8: an invoice and a credit note are never changed or removed, and another store cannot read them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

async function paidWithNote() {
  const shop = await kit.newShop({ registered: true });
  const placed = await kit.place(shop, { quantity: 2 });
  await kit.pay(shop, placed.orderId);
  const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
  await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
  const docs = await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId);
  return { shop, placed, invoice: docs.invoice, note: docs.creditNotes[0] };
}

/** A statement run as the application's own database role, in the shop's own transaction. */
async function asApp(storeId: string, text: string): Promise<{ readonly rows: readonly { readonly n: number }[] }> {
  const client = await kit.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.store_id', $1, true)", [storeId]);
    await client.query('SET LOCAL ROLE arabfy_app');
    return await client.query(text);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
}

describe('INV-7: append only', () => {
  it('the application role may not update or delete an invoice or a credit note (no grant)', async () => {
    const { shop } = await paidWithNote();
    for (const text of ['UPDATE invoices SET buyer_name = \'x\'', 'DELETE FROM invoices', 'UPDATE credit_notes SET reason = \'x\'', 'DELETE FROM credit_notes', 'TRUNCATE invoices', 'TRUNCATE credit_notes']) {
      await expect(asApp(shop.merchant.storeId, text)).rejects.toThrow(/permission denied/u);
    }
  });

  it('and no role may: the tables refuse it themselves, even for their owner', async () => {
    const { shop } = await paidWithNote();
    for (const text of ['UPDATE invoices SET buyer_name = \'x\'', 'DELETE FROM invoices', 'UPDATE credit_notes SET reason = \'x\'', 'DELETE FROM credit_notes']) {
      const client = await kit.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.store_id', $1, true)", [shop.merchant.storeId]);
        await expect(client.query(text)).rejects.toThrow(/tax\.document_immutable/u);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
    await expect(kit.admin.query('TRUNCATE invoices')).rejects.toThrow(/tax\.document_immutable|cannot truncate|violat/u);
  });
});

describe('INV-8: isolation', () => {
  it('another store sees none of them, by id, by list, or by order', async () => {
    const { shop, invoice, note, placed } = await paidWithNote();
    const other = await kit.newShop({ registered: true });
    const otherActor = other.merchant.actor;
    expect((await kit.tax.listInvoices(otherActor, {})).items).toHaveLength(0);
    expect((await kit.tax.listCreditNotes(otherActor, {})).items).toHaveLength(0);
    await expect(kit.tax.getInvoice(otherActor, invoice?.id ?? '')).rejects.toMatchObject({ code: 'tax.invoice_not_found' });
    await expect(kit.tax.getCreditNote(otherActor, note?.id ?? '')).rejects.toMatchObject({ code: 'tax.credit_note_not_found' });
    expect(await kit.tax.documentsOfOrder(otherActor, placed.orderId)).toEqual({ invoice: null, creditNotes: [] });
    // and the same at the table: the other store's transaction reads no row of this store's
    const seen = (await asApp(other.merchant.storeId, `SELECT count(*)::int AS n FROM invoices WHERE store_id = '${shop.merchant.storeId}'`));
    expect(seen.rows[0]?.n).toBe(0);
    const writes = asApp(other.merchant.storeId, `INSERT INTO document_counters (store_id, kind, last_number) VALUES ('${shop.merchant.storeId}', 'invoice', 1)`);
    await expect(writes).rejects.toThrow(/row-level security|violates/u);
  });
});
