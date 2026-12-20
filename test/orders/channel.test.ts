// PLT-6: every order is written with a channel, and an order without one is refused by a
// constraint in the database. `online_store` is the only channel now; the list extends by migration.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeRig, countOf, createOrdersRig, makeVariant, place, type OrdersRig } from './kit.ts';

let rig: OrdersRig;

beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('PLT-6: the order channel', () => {
  it('is online_store on an order from checkout, in the table, the event and the reading', async () => {
    const variantId = await makeVariant(rig);
    const placed = await place(rig, { variantId });
    const row = await rig.admin.query<{ channel: string }>('SELECT channel FROM orders WHERE id = $1', [placed.orderId]);
    expect(row.rows[0]?.channel).toBe('online_store');
    const event = await rig.admin.query<{ payload: { channel: string } }>("SELECT payload FROM outbox_events WHERE entity_id = $1 AND type = 'order.created'", [placed.orderId]);
    expect(event.rows[0]?.payload.channel).toBe('online_store');
    expect((await rig.orders.getOrder(rig.owner, placed.orderId)).channel).toBe('online_store');
  });

  it('refuses an unknown or empty channel in the use case, and writes nothing', async () => {
    const variantId = await makeVariant(rig, { stock: 2 });
    const before = await countOf(rig, 'orders');
    for (const channel of ['', 'pos', 'ONLINE_STORE']) {
      await expect(place(rig, { variantId, channel }), channel).rejects.toMatchObject({ code: 'orders.channel_invalid' });
    }
    expect(await countOf(rig, 'orders')).toBe(before);
  });

  it('refuses in the database a row with no channel, a null one, or one outside the list', async () => {
    // Each attempt takes the counter's next number first, as the use case does, so only the channel can be wrong.
    const attempt = async (channel: string | null, omit = false) => {
      const client = await rig.admin.connect();
      try {
        await client.query('BEGIN');
        const next = await client.query<{ last_number: string }>('UPDATE order_counters SET last_number = last_number + 1 WHERE store_id = $1 RETURNING last_number::text', [rig.shop.storeId]);
        const number = next.rows[0]?.last_number;
        await client.query(
          `INSERT INTO orders (store_id, id, number, ${omit ? '' : 'channel,'} status, fulfilment_status, payment_status, payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
                               cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, tracking_token, confirm_deadline, created_at, updated_at)
           SELECT store_id, gen_random_uuid(), $2::bigint, ${omit ? '' : '$3,'} status, fulfilment_status, payment_status, payment_method, currency, subtotal_minor, discount_minor, delivery_minor,
                  cod_fee_minor, total_minor, phone, contact_name, language, placed_ip, 'tok-' || gen_random_uuid()::text, confirm_deadline, created_at, updated_at
             FROM orders WHERE store_id = $1 LIMIT 1`,
          omit ? [rig.shop.storeId, number] : [rig.shop.storeId, number, channel],
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    };
    await place(rig, { variantId: await makeVariant(rig) });
    await expect(attempt(null)).rejects.toMatchObject({ code: '23502' });
    await expect(attempt(null, true)).rejects.toMatchObject({ code: '23502' });
    await expect(attempt('pos')).rejects.toMatchObject({ code: '23514' });
    await expect(attempt('')).rejects.toMatchObject({ code: '23514' });
  });

  it('cannot be changed once the order exists', async () => {
    const placed = await place(rig, { variantId: await makeVariant(rig) });
    await expect(rig.admin.query("UPDATE orders SET channel = 'online_store' WHERE id = $1", [placed.orderId])).resolves.toBeDefined();
    await expect(rig.admin.query("UPDATE orders SET channel = 'pos' WHERE id = $1", [placed.orderId])).rejects.toThrow();
  });
});
