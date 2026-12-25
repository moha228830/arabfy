// ORD-27: an order keeps the zone's name and fee and the payment method's name of the day it was
// placed. Renaming the zone, or removing it, changes nothing on the orders already made, and the
// database refuses a rewrite of what was kept. The orders that were there before get it by migration.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { paymentMethodRule } from '../../src/modules/orders/index.ts';
import { closeRig, createOrdersRig, freshIp, makeVariant, place, rowOf, type OrdersRig } from './kit.ts';

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function seedZone(nameAr: string, nameEn: string, fee: number): Promise<string> {
  const id = randomUUID();
  await rig.admin.query('INSERT INTO delivery_zones (store_id, id, name_ar, name_en, fee_amount) VALUES ($1, $2, $3, $4, $5)', [rig.shop.storeId, id, nameAr, nameEn, fee]);
  return id;
}

const track = (token: string): ReturnType<typeof rig.orders.trackOrder> => rig.orders.trackOrder({ storeId: rig.shop.storeId, ip: freshIp(), query: { token } });

describe('ORD-27: the order keeps its zone and its method', () => {
  it('shows the zone and the method as they were, after the zone is renamed and then removed', async () => {
    const zoneId = await seedZone('الرياض', 'Riyadh', 700);
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), zoneId, method: 'manual' });
    const expected = {
      zoneId,
      zoneName: { ar: 'الرياض', en: 'Riyadh' },
      zoneFeeMinor: '700',
      paymentMethodName: paymentMethodRule('manual').name,
    };
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject(expected);

    await rig.admin.query('UPDATE delivery_zones SET name_ar = $2, name_en = $3, fee_amount = 900 WHERE id = $1', [zoneId, 'جدة', 'Jeddah']);
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject(expected);
    await rig.admin.query('DELETE FROM delivery_zones WHERE id = $1', [zoneId]);
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject(expected);
    expect(await track(placed.trackingToken)).toMatchObject({ zoneName: { ar: 'الرياض', en: 'Riyadh' } });
  });

  it('is written by the database to the order row, whole', async () => {
    const zoneId = await seedZone('الدمام', 'Dammam', 1200);
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), zoneId });
    const row = await rig.admin.query('SELECT zone_name_ar, zone_name_en, zone_fee_minor::text AS fee, payment_method_name_ar, payment_method_name_en FROM orders WHERE id = $1', [placed.orderId]);
    expect(row.rows[0]).toEqual({ zone_name_ar: 'الدمام', zone_name_en: 'Dammam', fee: '1200', payment_method_name_ar: paymentMethodRule('cod').name.ar, payment_method_name_en: paymentMethodRule('cod').name.en });
  });

  it('refuses a rewrite of what was kept', async () => {
    const zoneId = await seedZone('مكة', 'Makkah', 500);
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), zoneId });
    for (const change of ["zone_name_en = 'Other'", 'zone_fee_minor = 1', "payment_method_name_ar = 'x'"]) {
      await expect(rig.admin.query(`UPDATE orders SET ${change} WHERE id = $1`, [placed.orderId]), change).rejects.toMatchObject({ code: '23514' });
    }
    expect((await rowOf(rig, placed.orderId)).version).toBe(1);
  });
});

describe('ORD-27: the orders from before', () => {
  it('get the zone as it is now and the method by migration, without touching their version or time', async () => {
    const zoneId = await seedZone('أبها', 'Abha', 600);
    const placed = await place(rig, { variantId: await makeVariant(rig, { stock: 5 }), zoneId, method: 'manual' });
    // The state of an order placed before the snapshot existed (a superuser may skip the triggers).
    const legacy = await rig.admin.connect();
    try {
      await legacy.query('SET session_replication_role = replica');
      await legacy.query("UPDATE orders SET zone_name_ar = '', zone_name_en = '', zone_fee_minor = NULL, payment_method_name_ar = '', payment_method_name_en = '' WHERE id = $1", [placed.orderId]);
    } finally {
      legacy.release();
    }
    const before = await rowOf(rig, placed.orderId);
    const file = fileURLToPath(new URL('../../db/migrations/0055_order_snapshot_backfill.sql', import.meta.url));
    await rig.catalog.stores.td.asMigrator(await readFile(file, 'utf8'));
    expect(await rig.orders.getOrder(rig.owner, placed.orderId)).toMatchObject({
      zoneName: { ar: 'أبها', en: 'Abha' },
      zoneFeeMinor: '600',
      paymentMethodName: paymentMethodRule('manual').name,
    });
    expect((await rowOf(rig, placed.orderId)).version).toBe(before.version);
  });
});
