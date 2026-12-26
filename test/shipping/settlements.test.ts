// oxlint-disable unicorn/consistent-function-scoping
// CAR-12: the cash a carrier collected on delivery. The merchant sees what each carrier owes, records what it paid, and the database
// itself refuses what no code may do: a parcel settled twice, a parcel of another carrier or not collected, more than was collected.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { refusal } from '../apps/kit.ts';
import { createCarrierRig, type CarrierRig } from './stubs/carrier-rig.ts';

let t: CarrierRig;
beforeAll(async () => {
  t = await createCarrierRig();
  await t.enableOto();
  await t.enableAramex();
});
afterAll(async () => {
  await t.close();
});

interface Made {
  readonly orderId: string;
  readonly shipmentId: string;
  readonly waybill: string;
  readonly cash: bigint;
}

/** An order of this price, a waybill with the carrier; delivered and collected as the carrier and the merchant do when asked to. */
async function parcel(app: 'oto' | 'aramex', price: bigint, stop: 'waybill' | 'delivered' | 'collected' = 'collected'): Promise<Made> {
  const v = await t.variant({ priceMinor: price });
  const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod' });
  await t.confirm(placed.orderId);
  const shipmentId = (await t.carrierOrders.getOrder(t.staff, placed.orderId)).shipments[0]?.id ?? '';
  const waybill = (await t.carrierOrders.createWaybill(t.staff, placed.orderId, shipmentId, app)).shipments[0]?.waybill ?? '';
  if (stop !== 'waybill') {
    if (app === 'oto') t.oto.say(waybill, 'delivered');
    else t.aramex.update(waybill, t.aramex.codeOf('delivered'));
    await t.carrierOrders.refreshTracking(t.staff, placed.orderId, shipmentId);
  }
  if (stop === 'collected') await t.carrierOrders.perform(t.staff, placed.orderId, { action: 'collect' });
  const detail = await t.carrierOrders.getOrder(t.staff, placed.orderId);
  return { orderId: placed.orderId, shipmentId, waybill, cash: BigInt(detail.shipments[0]?.dueMinor ?? '0') };
}
const owed = async (app: string) => (await t.carrierOrders.carrierSettlements(t.staff)).carriers.find((c) => c.carrierApp === app);
const record = (app: string, amount: bigint | string, ids: readonly string[], over: { settledOn?: string; reference?: string } = {}) =>
  t.carrierOrders.recordSettlement(t.staff, { carrierApp: app, amountMinor: amount.toString(), settledOn: over.settledOn ?? '2026-01-15', reference: over.reference ?? 'PAY-1', shipmentIds: ids });

describe('CAR-12: what each carrier owes', () => {
  it('lists only delivered parcels whose cash was collected, under their own carrier', async () => {
    const a = await parcel('oto', 5000n);
    const b = await parcel('oto', 7000n, 'delivered');
    const c = await parcel('oto', 9000n, 'waybill');
    const d = await parcel('aramex', 3000n);
    const oto = await owed('oto');
    const ids = oto?.parcels.map((p) => p.shipmentId) ?? [];
    expect(ids).toContain(a.shipmentId);
    expect(ids).not.toContain(b.shipmentId);
    expect(ids).not.toContain(c.shipmentId);
    expect(ids).not.toContain(d.shipmentId);
    expect((await owed('aramex'))?.parcels.map((p) => p.shipmentId)).toContain(d.shipmentId);
    const sum = (oto?.parcels ?? []).reduce((s, p) => s + BigInt(p.collectedMinor), 0n);
    expect(oto?.owedMinor).toBe(sum.toString());
    expect(oto?.parcels.find((p) => p.shipmentId === a.shipmentId)?.collectedMinor).toBe(a.cash.toString());
  });
});

describe('CAR-12: recording a payment', () => {
  it('takes the parcels out of what is owed, keeps the payment with its date and reference, and lets the carrier keep its fee', async () => {
    const a = await parcel('oto', 5000n);
    const b = await parcel('oto', 6000n);
    const view = await record('oto', a.cash + b.cash - 700n, [a.shipmentId, b.shipmentId], { reference: 'OTO-PAY-77', settledOn: '2026-01-20' });
    expect(view).toMatchObject({ carrierApp: 'oto', reference: 'OTO-PAY-77', settledOn: '2026-01-20', parcelCount: 2, amountMinor: (a.cash + b.cash - 700n).toString() });
    const after = await t.carrierOrders.carrierSettlements(t.staff);
    expect(after.carriers.find((c) => c.carrierApp === 'oto')?.parcels.map((p) => p.shipmentId) ?? []).not.toContain(a.shipmentId);
    expect(after.settlements.find((s) => s.id === view.id)).toMatchObject({ reference: 'OTO-PAY-77', parcelCount: 2 });
  });

  it('refuses more than the parcels collected', async () => {
    const a = await parcel('oto', 5000n);
    expect(await refusal(record('oto', a.cash + 1n, [a.shipmentId]))).toBe('orders.settlement_exceeds');
    expect((await owed('oto'))?.parcels.map((p) => p.shipmentId)).toContain(a.shipmentId);
  });

  it('refuses a parcel twice, one that is not collected, one of another carrier, and one that does not exist', async () => {
    const a = await parcel('oto', 5000n);
    await record('oto', a.cash, [a.shipmentId]);
    expect(await refusal(record('oto', a.cash, [a.shipmentId]))).toBe('orders.settlement_parcel_invalid');
    const notCollected = await parcel('oto', 4000n, 'delivered');
    expect(await refusal(record('oto', 1n, [notCollected.shipmentId]))).toBe('orders.settlement_parcel_invalid');
    const other = await parcel('aramex', 4000n);
    expect(await refusal(record('oto', other.cash, [other.shipmentId]))).toBe('orders.settlement_parcel_invalid');
    expect(await refusal(record('oto', 1n, ['3d9b2a54-6c47-4f43-9d0b-0f5a2b5a6c11']))).toBe('orders.settlement_parcel_invalid');
  });

  it('refuses what is not a payment: no amount, a fraction, a bad or future date, no parcels', async () => {
    const a = await parcel('oto', 5000n);
    expect(await refusal(record('oto', '0', [a.shipmentId]))).toBe('orders.settlement_amount_invalid');
    expect(await refusal(record('oto', '-5', [a.shipmentId]))).toBe('orders.settlement_amount_invalid');
    expect(await refusal(record('oto', '12.5', [a.shipmentId]))).toBe('orders.settlement_amount_invalid');
    expect(await refusal(record('oto', '100', [a.shipmentId], { settledOn: '2026-13-40' }))).toBe('orders.settlement_date_invalid');
    expect(await refusal(record('oto', '100', [a.shipmentId], { settledOn: '2999-01-01' }))).toBe('orders.settlement_date_invalid');
    expect(await refusal(record('oto', '100', []))).toBe('orders.settlement_parcels_invalid');
    expect(await refusal(record('oto', '100', ['not-a-uuid']))).toBe('orders.settlement_parcels_invalid');
    expect(await refusal(record('oto', '100', [a.shipmentId], { reference: 'x'.repeat(121) }))).toBe('orders.settlement_text_invalid');
  });

  it('settles a parcel once when two payments race for it', async () => {
    const a = await parcel('oto', 5000n);
    const results = await Promise.allSettled([record('oto', a.cash, [a.shipmentId], { reference: 'A' }), record('oto', a.cash, [a.shipmentId], { reference: 'B' })]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rows = await t.sql<{ n: string }>('SELECT count(*)::text AS n FROM carrier_settlement_parcels WHERE shipment_id = $1', [a.shipmentId]);
    expect(rows[0]?.n).toBe('1');
  });

  it('keeps the carriers apart: one payment is for one carrier', async () => {
    const a = await parcel('oto', 5000n);
    const b = await parcel('aramex', 5000n);
    expect(await refusal(record('oto', a.cash + b.cash, [a.shipmentId, b.shipmentId]))).toBe('orders.settlement_parcel_invalid');
  });
});

describe('CAR-12: the database refuses it too', () => {
  const insert = async (settlement: { app: string; amount: bigint }, parcels: readonly { id: string; collected: bigint }[]): Promise<void> => {
    const td = t.rig.catalog.stores.td;
    await td.db.withStore(t.shop.storeId, async (tx) => {
      const id = crypto.randomUUID();
      await sql`INSERT INTO carrier_settlements (store_id, id, carrier_app, amount_minor, currency, settled_on, recorded_by) VALUES (${t.shop.storeId}, ${id}::uuid, ${settlement.app}, ${settlement.amount.toString()}::bigint, 'SAR', '2026-01-01', 'test')`.execute(tx);
      for (const p of parcels) await sql`INSERT INTO carrier_settlement_parcels (store_id, settlement_id, shipment_id, collected_minor) VALUES (${t.shop.storeId}, ${id}::uuid, ${p.id}::uuid, ${p.collected.toString()}::bigint)`.execute(tx);
    });
  };
  const message = async (run: Promise<unknown>): Promise<string> => {
    try {
      await run;
    } catch (error) {
      return (error instanceof Error ? error.message : '') + JSON.stringify(error, Object.getOwnPropertyNames(error));
    }
    return 'no refusal';
  };

  it('refuses a settlement of more than its parcels, a parcel of another carrier, a parcel not collected, and a parcel twice', async () => {
    const a = await parcel('oto', 5000n);
    expect(await message(insert({ app: 'oto', amount: a.cash + 1n }, [{ id: a.shipmentId, collected: a.cash }]))).toContain('orders.settlement_exceeds');
    expect(await message(insert({ app: 'aramex', amount: a.cash }, [{ id: a.shipmentId, collected: a.cash }]))).toContain('orders.settlement_parcel_invalid');
    const b = await parcel('oto', 5000n, 'delivered');
    expect(await message(insert({ app: 'oto', amount: 100n }, [{ id: b.shipmentId, collected: 100n }]))).toContain('orders.settlement_parcel_invalid');
    expect(await message(insert({ app: 'oto', amount: a.cash }, [{ id: a.shipmentId, collected: a.cash }]))).toBe('no refusal');
    expect(await message(insert({ app: 'oto', amount: a.cash }, [{ id: a.shipmentId, collected: a.cash }]))).not.toBe('no refusal');
  });

  it('refuses parcels that together are more than their order was worth', async () => {
    const a = await parcel('oto', 5000n);
    expect(await message(insert({ app: 'oto', amount: a.cash * 3n }, [{ id: a.shipmentId, collected: a.cash * 3n }]))).toContain('orders.settlement_exceeds');
  });

  it('keeps a payment written once: nobody changes or deletes it', async () => {
    const a = await parcel('oto', 5000n);
    const view = await record('oto', a.cash, [a.shipmentId]);
    const td = t.rig.catalog.stores.td;
    expect(await message(td.db.withStore(t.shop.storeId, (tx) => sql`UPDATE carrier_settlements SET amount_minor = 1 WHERE id = ${view.id}::uuid`.execute(tx)))).not.toBe('no refusal');
    expect(await message(td.db.withStore(t.shop.storeId, (tx) => sql`DELETE FROM carrier_settlement_parcels WHERE settlement_id = ${view.id}::uuid`.execute(tx)))).not.toBe('no refusal');
  });
});
