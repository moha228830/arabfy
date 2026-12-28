// The one change of money an order may take after it is made (spec 18.15, UPS-2): a line added by its offer, to a cash
// order nothing has been collected for and nothing has left. The database refuses the same change for every other order.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from '../checkout-pages/kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

async function placeCod(): Promise<string> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  expect((await kit.post(CHECKOUT_HOST, path, formFor(shop, key))).statusCode).toBe(303);
  const r = await kit.rig.catalog.stores.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
  return r.rows[0]?.id ?? '';
}

/** Puts an order in a state directly, past its guard (test set-up only). */
async function force(orderId: string, set: string): Promise<void> {
  const client = await kit.rig.catalog.stores.td.admin.connect();
  try {
    await client.query('SET session_replication_role = replica');
    await client.query(`UPDATE orders SET ${set} WHERE store_id = $1 AND id = $2`, [shop.storeId, orderId]);
    await client.query('SET session_replication_role = DEFAULT');
  } finally {
    client.release();
  }
}

/** Adds a line of 1000 and moves the order's money with it, as the application's role, under `action`. */
function addLine(orderId: string, action: string): Promise<void> {
  return kit.rig.inTransaction(shop, async (tx) => {
    await sql`SELECT set_config('app.order_action', ${action}, true), set_config('app.order_actor_kind', 'shopper', true), set_config('app.order_actor_id', 'offer', true)`.execute(tx);
    await sql`
      INSERT INTO order_lines (store_id, id, order_id, position, variant_id, product_id, quantity, unit_price_minor, line_total_minor, title_ar, title_en, variant_title_ar, variant_title_en, taxable_minor)
      VALUES (${shop.storeId}, ${randomUUID()}, ${orderId}, 2, ${randomUUID()}, ${randomUUID()}, 1, 1000, 1000, 'إضافة', 'Extra', '', '', 1000)`.execute(tx);
    await sql`UPDATE orders SET subtotal_minor = subtotal_minor + 1000, total_minor = total_minor + 1000 WHERE store_id = ${shop.storeId} AND id = ${orderId}`.execute(tx);
  });
}

async function totals(orderId: string): Promise<readonly [string, string]> {
  const r = await kit.rig.catalog.stores.td.admin.query<{ subtotal_minor: string; total_minor: string }>('SELECT subtotal_minor::text, total_minor::text FROM orders WHERE store_id = $1 AND id = $2', [shop.storeId, orderId]);
  return [r.rows[0]?.subtotal_minor ?? '', r.rows[0]?.total_minor ?? ''];
}

describe('the orders guard and the offer', () => {
  it('lets the offer add a line to a cash order that is waiting to be confirmed', async () => {
    const id = await placeCod();
    await addLine(id, 'offer_add');
    expect(await totals(id)).toEqual(['5500', '6500']);
  });

  it.each([
    ['a card order', "payment_method = 'card'"],
    ['an order being prepared', "status = 'confirmed', fulfilment_status = 'preparing'"],
    ['an order out for delivery', "status = 'confirmed', fulfilment_status = 'out_for_delivery', delivery_attempts = 1"],
    ['a cancelled order', "status = 'cancelled', payment_status = 'voided'"],
    ['a collected cash order', "status = 'completed', fulfilment_status = 'delivered', delivery_attempts = 1, payment_status = 'collected'"],
  ])('refuses the same change for %s', async (_name, set) => {
    const id = await placeCod();
    await force(id, set);
    const before = await totals(id);
    await expect(addLine(id, 'offer_add')).rejects.toThrow(/orders\.immutable/u);
    expect(await totals(id)).toEqual(before);
  });

  it.each(['', 'confirm', 'cancel', 'sync', 'offer_added'])('refuses the same change under the action "%s"', async (action) => {
    const id = await placeCod();
    await expect(addLine(id, action)).rejects.toThrow(/orders\.immutable/u);
    expect(await totals(id)).toEqual(['4500', '5500']);
  });

  // A card or points paid part of the order (spec 18.14): what the shopper pays on delivery would no longer match them.
  it.each([
    ['part paid by a gift card', "INSERT INTO order_gift_tenders (store_id, order_id, gift_card_id, amount_minor, at) VALUES ($1, $2, gen_random_uuid(), 500, now())"],
    ['part paid with loyalty points', "INSERT INTO loyalty_redemptions (store_id, order_id, customer_id, points, amount_minor, at) VALUES ($1, $2, gen_random_uuid(), 50, 500, now())"],
  ])('refuses the offer for an order %s', async (_name, insert) => {
    const id = await placeCod();
    const client = await kit.rig.catalog.stores.td.admin.connect();
    try {
      await client.query('SET session_replication_role = replica');
      await client.query(insert, [shop.storeId, id]);
      await client.query('SET session_replication_role = DEFAULT');
    } finally {
      client.release();
    }
    await expect(addLine(id, 'offer_add')).rejects.toThrow(/offers\.paid_with_rewards/u);
    expect(await totals(id)).toEqual(['4500', '5500']);
  });

  it('refuses a total that the lines do not add up to', async () => {
    const id = await placeCod();
    await expect(
      kit.rig.inTransaction(shop, async (tx) => {
        await sql`SELECT set_config('app.order_action', 'offer_add', true)`.execute(tx);
        await sql`UPDATE orders SET subtotal_minor = subtotal_minor + 1000, total_minor = total_minor + 1000 WHERE store_id = ${shop.storeId} AND id = ${id}`.execute(tx);
      }),
    ).rejects.toThrow(/orders\.lines_invalid/u);
  });
});
