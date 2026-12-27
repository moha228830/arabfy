// RPT-1 (spec 18.10): money collected, a refund with its id, a finished return, an invoice and a credit note, a cancelled order,
// a parcel and a carrier's payment each write their event in the same transaction as the change, with ids and tokens only; a change
// that is rolled back writes none.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTaxKit, type TaxKit, type TaxShop } from '../tax/kit.ts';

let kit: TaxKit;
beforeAll(async () => {
  kit = await createTaxKit();
});
afterAll(async () => {
  await kit.close();
});

interface EventRow {
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly entity_id: string;
}
const eventsOf = (shop: TaxShop, types: readonly string[]) =>
  kit.rows<EventRow>('SELECT type, payload, entity_id FROM outbox_events WHERE store_id = $1 AND type = ANY($2) ORDER BY created_at, type', [shop.merchant.storeId, types]);

async function paid(shop: TaxShop, quantity = 2) {
  const placed = await kit.place(shop, { quantity });
  await kit.pay(shop, placed.orderId);
  return { orderId: placed.orderId, order: await kit.orders.getOrder(shop.merchant.actor, placed.orderId) };
}

describe('the events of money, documents and parcels', () => {
  it('collecting cash writes payment.captured and, for a registered store, invoice.issued', async () => {
    const shop = await kit.newShop({ registered: true });
    const { orderId } = await paid(shop);
    const events = await eventsOf(shop, ['payment.captured', 'invoice.issued']);
    expect(events.map((e) => e.type).toSorted()).toEqual(['invoice.issued', 'payment.captured']);
    expect(events.find((e) => e.type === 'payment.captured')?.payload).toEqual({ orderId, method: 'cod' });
  });

  it('a refund writes refund.recorded with the refund id, and credit_note.issued', async () => {
    const shop = await kit.newShop({ registered: true });
    const { orderId, order } = await paid(shop);
    const done = await kit.orders.refundOrder(shop.merchant.actor, orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] });
    const [recorded] = await eventsOf(shop, ['refund.recorded']);
    expect(recorded?.payload).toEqual({ orderId, method: 'cod', refundId: done.refund.id });
    expect(await eventsOf(shop, ['credit_note.issued'])).toHaveLength(1);
  });

  it('a refund that is rolled back at commit writes no event', async () => {
    const shop = await kit.newShop({ registered: true });
    const { orderId, order } = await paid(shop);
    await kit.admin.query(`CREATE FUNCTION test_refuse_refund() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$;
      CREATE CONSTRAINT TRIGGER test_refuse AFTER INSERT ON payment_transactions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'refund') EXECUTE FUNCTION test_refuse_refund()`);
    try {
      await expect(kit.orders.refundOrder(shop.merchant.actor, orderId, { lines: [{ lineId: order.lines[0]?.id ?? '', quantity: 1 }] })).rejects.toThrow();
      expect(await eventsOf(shop, ['refund.recorded', 'credit_note.issued'])).toEqual([]);
    } finally {
      await kit.admin.query('DROP TRIGGER test_refuse ON payment_transactions; DROP FUNCTION test_refuse_refund()');
    }
  });

  it('cancelling writes order.cancelled; a received return writes return.completed', async () => {
    const shop = await kit.newShop();
    const placed = await kit.place(shop);
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'confirm' });
    await kit.orders.perform(shop.merchant.actor, placed.orderId, { action: 'cancel', reason: 'changed their mind' });
    expect((await eventsOf(shop, ['order.cancelled'])).map((e) => e.entity_id)).toEqual([placed.orderId]);

    const { orderId, order } = await paid(shop);
    const lineId = order.lines[0]?.id ?? '';
    const asked = await kit.orders.requestReturn(shop.merchant.actor, orderId, { reason: 'too small', lines: [{ lineId, quantity: 1 }] });
    await kit.orders.decideReturn(shop.merchant.actor, orderId, asked.id, { approve: true });
    await kit.orders.receiveReturn(shop.merchant.actor, orderId, asked.id, { lines: [{ lineId, receivedQuantity: 1, disposition: 'restock' }] });
    expect((await eventsOf(shop, ['return.completed'])).map((e) => e.payload)).toEqual([{ orderId }]);
  });

  it('shipping writes shipment.changed and a carrier payment writes settlement.recorded', async () => {
    const shop = await kit.newShop();
    const { orderId } = await paid(shop);
    expect((await eventsOf(shop, ['shipment.changed'])).length).toBeGreaterThan(0);
    await kit.admin.query("UPDATE shipments SET carrier_app = 'smsa' WHERE order_id = $1", [orderId]);
    const owed = await kit.orders.carrierSettlements(shop.merchant.actor);
    const carrier = owed.carriers.find((c) => c.parcels.some((p) => p.orderId === orderId));
    await kit.orders.recordSettlement(shop.merchant.actor, {
      carrierApp: carrier?.carrierApp ?? '',
      amountMinor: carrier?.owedMinor ?? '',
      settledOn: '2030-01-01',
      shipmentIds: carrier?.parcels.map((p) => p.shipmentId) ?? [],
    });
    const [settled] = await eventsOf(shop, ['settlement.recorded']);
    expect(settled?.payload['itemIds']).toEqual(carrier?.parcels.map((p) => p.shipmentId));
  });

  it('no payload of these events carries a name, a phone or an address', async () => {
    const all = await kit.rows<{ payload: unknown }>('SELECT payload FROM outbox_events');
    expect(JSON.stringify(all)).not.toMatch(/سعد|\+9665|\+2010|الملك فهد/u);
  });
});
