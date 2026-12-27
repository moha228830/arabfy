// INV-5, INV-6: every refund of an order that has an invoice writes ONE credit note, in its own transaction, from the invoice's
// frozen rates; the notes never add up to more than the invoice (the total and the tax), even for two refunds at once.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit, type TaxShop } from './kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

const notesOf = (orderId: string) => kit.rows<{ number: string; kind: string; total_minor: string; tax_minor: string; reason: string }>('SELECT number, kind, total_minor::text, tax_minor::text, reason FROM credit_notes WHERE order_id = $1 ORDER BY seq', [orderId]);

/** A paid order of three units of a 100.00 product (300.00 incl. 15%: tax 39.13). */
async function paidOrder(shop: TaxShop, quantity = 3) {
  const placed = await kit.place(shop, { quantity });
  await kit.pay(shop, placed.orderId);
  const order = await kit.orders.getOrder(shop.merchant.actor, placed.orderId);
  const invoice = (await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId)).invoice;
  if (invoice === null) throw new Error('an invoice is issued when the order is paid');
  return { placed, order, invoice, lineId: order.lines[0]?.id ?? '' };
}

describe('INV-5: a credit note for each refund', () => {
  it('a partial refund, then the rest of the lines: two notes, in the notes\' own sequence, tax from the invoice\'s rate', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, invoice, lineId } = await paidOrder(shop);
    expect(invoice.totalMinor).toBe('30000');
    expect(invoice.taxMinor).toBe('3913');
    const first = await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }], reason: 'damaged' });
    let notes = await notesOf(placed.orderId);
    expect(notes).toEqual([{ number: 'CN-000001', kind: 'partial', total_minor: '10000', tax_minor: '1304', reason: 'damaged' }]);
    expect(first.refund.amountMinor).toBe('10000');
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    notes = await notesOf(placed.orderId);
    expect(notes.map((n) => n.number)).toEqual(['CN-000001', 'CN-000002']);
    expect(notes.map((n) => n.total_minor)).toEqual(['10000', '10000']);
  });

  it('what is left on the order when it ends takes the last of the tax, so all the notes add up to the invoice exactly', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, invoice, lineId } = await paidOrder(shop);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    // the rest comes back as a return after delivery (the money back is ticked)
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'return_after', reason: 'customer returned it', refundedToCustomer: true });
    const notes = await notesOf(placed.orderId);
    expect(notes.map((n) => n.kind)).toEqual(['partial', 'partial', 'close']);
    expect(notes.reduce((s, n) => s + BigInt(n.total_minor), 0n)).toBe(BigInt(invoice.totalMinor));
    expect(notes.reduce((s, n) => s + BigInt(n.tax_minor), 0n)).toBe(BigInt(invoice.taxMinor));
    // the order's own history keeps why it ended; the note says how (its kind)
    expect(notes[2]?.reason).toBe('');
  });

  it('an order ended after payment by a cancellation or a return that gives it all back writes one note for all of it', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, invoice } = await paidOrder(shop, 1);
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'return_after', reason: 'returned', refundedToCustomer: true });
    const notes = await notesOf(placed.orderId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'close', total_minor: invoice.totalMinor, tax_minor: invoice.taxMinor });
  });

  it('a return that came back writes a note of its own kind, with its lines', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, lineId } = await paidOrder(shop);
    const ret = await kit.orders.requestReturn(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 2 }], refundShipping: false });
    await kit.orders.decideReturn(shop.merchant.actor, placed.orderId, ret.id, { approve: true });
    await kit.orders.receiveReturn(shop.merchant.actor, placed.orderId, ret.id, { lines: [{ lineId, receivedQuantity: 2, disposition: 'restock' }] });
    const notes = await notesOf(placed.orderId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'return', total_minor: '20000' });
    const listed = await kit.tax.documentsOfOrder(shop.merchant.actor, placed.orderId);
    expect(listed.creditNotes[0]?.lines).toEqual([expect.objectContaining({ quantity: 2, amountMinor: '20000' })]);
    expect(listed.creditNotes[0]?.invoiceNumber).toBe(listed.invoice?.number);
  });

  it('exclusive prices: the refund is the price and its tax, and the note carries the tax of the units refunded', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: false });
    const { placed, invoice, lineId } = await paidOrder(shop);
    expect(invoice).toMatchObject({ totalMinor: '34500', taxMinor: '4500', taxAddedMinor: '4500' });
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    const notes = await notesOf(placed.orderId);
    // one of three units: 10000 and its tax 1500 (a third of 4500)
    expect(notes[0]).toMatchObject({ total_minor: '11500', tax_minor: '1500' });
  });

  it('no note before the invoice: a refund of an order of an unregistered store, or before it was paid, writes none', async () => {
    const plain = await kit.newShop({});
    const placed = await kit.place(plain, { quantity: 3 });
    await kit.pay(plain, placed.orderId);
    const lineId = (await kit.orders.getOrder(plain.merchant.actor, placed.orderId)).lines[0]?.id ?? '';
    await kit.orders.refundOrder(plain.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    expect(await notesOf(placed.orderId)).toHaveLength(0);

    const shop = await kit.newShop({ registered: true });
    const unpaid = await kit.place(shop);
    await kit.orders.perform(shop.merchant.actor, unpaid.orderId, { action: 'confirm' });
    await kit.orders.perform(shop.merchant.actor, unpaid.orderId, { action: 'cancel', reason: 'no need' });
    expect(await notesOf(unpaid.orderId)).toHaveLength(0);
  });
});

describe('INV-6: never more than the invoice', () => {
  it('the database refuses a note that would take the total or the tax past the invoice', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, invoice } = await paidOrder(shop, 1);
    const client = await kit.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.store_id', $1, true)", [shop.merchant.storeId]);
      await client.query('ALTER TABLE credit_notes DISABLE TRIGGER USER');
      await client.query('ALTER TABLE payment_transactions DISABLE TRIGGER payment_transactions_guard');
      const insert = (amount: number) =>
        client.query(
          `INSERT INTO payment_transactions (store_id, id, order_id, kind, amount_minor, currency, provider, idempotency_key, actor_kind, actor_id, at)
           VALUES ($1, gen_random_uuid(), $2, 'refund', $3, 'SAR', 'cod', gen_random_uuid()::text, 'staff', 'x', now())`,
          [shop.merchant.storeId, placed.orderId, amount],
        );
      await client.query('ALTER TABLE credit_notes ENABLE TRIGGER USER');
      await expect(insert(Number(invoice.totalMinor) + 1)).rejects.toThrow(/tax\.credit_exceeds/u);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('two refunds of the same lines at once: one note, the other refused, the notes stay within the invoice', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, invoice, lineId } = await paidOrder(shop, 2);
    const results = await Promise.allSettled([1, 2, 3].map(() => kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] })));
    const done = results.filter((r) => r.status === 'fulfilled').length;
    expect(done).toBe(1);
    const notes = await notesOf(placed.orderId);
    expect(notes).toHaveLength(done);
    expect(notes.reduce((s, n) => s + BigInt(n.total_minor), 0n) <= BigInt(invoice.totalMinor)).toBe(true);
    expect(notes.reduce((s, n) => s + BigInt(n.tax_minor), 0n) <= BigInt(invoice.taxMinor)).toBe(true);
  });

  it('a credit note is one per refund: the same refund cannot be corrected twice', async () => {
    const shop = await kit.newShop({ registered: true, inclusive: true });
    const { placed, lineId } = await paidOrder(shop);
    await kit.orders.refundOrder(shop.merchant.actor, placed.orderId, { lines: [{ lineId, quantity: 1 }] });
    const key = await kit.row<{ n: string }>('SELECT count(DISTINCT refund_transaction_id)::text AS n FROM credit_notes WHERE order_id = $1', [placed.orderId]);
    expect(key?.n).toBe('1');
    const dup = kit.admin.query('INSERT INTO credit_notes (store_id, seq, number, invoice_id, order_id, refund_transaction_id, kind, reason, issued_at, currency, lines, shipping_minor, total_minor, tax_minor) SELECT store_id, 99, \'CN-000099\', invoice_id, order_id, refund_transaction_id, kind, reason, issued_at, currency, lines, shipping_minor, total_minor, tax_minor FROM credit_notes WHERE order_id = $1', [placed.orderId]);
    await expect(dup).rejects.toThrow(/credit_notes_refund_key|row-level|violat/u);
  });
});
