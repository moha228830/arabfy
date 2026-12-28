// UPS-1 and UPS-3 (spec 18.15): accepting the offer. A cash order waiting or confirmed takes the line itself, priced by
// the one discount engine, with its stock reserved and its money still adding up; a card order takes a linked order
// that goes to payment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledgerProblems } from '../../src/modules/orders/domain/ledger.ts';
import { startOffers, type OffersKit } from './kit.ts';

let kit: OffersKit;

beforeAll(async () => {
  kit = await startOffers();
});
afterAll(async () => {
  await kit.close();
});

const available = async (variantId: string): Promise<number> => (await kit.query<{ available: number }>('SELECT available FROM inventory_levels WHERE variant_id = $1', [variantId]))[0]?.available ?? -1;
const lines = (orderId: string): Promise<{ position: number; variant_id: string; unit: string; total: string; tax: string }[]> =>
  kit.query('SELECT position, variant_id, unit_price_minor::text AS unit, line_total_minor::text AS total, tax_minor::text AS tax FROM order_lines WHERE order_id = $1 ORDER BY position', [orderId]);

describe('UPS-1: a cash order takes the line', () => {
  it('shows the price the engine gives, then adds the line with stock, totals, history and an event', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    const before = await kit.order_row(placed.orderId);
    expect(before).toMatchObject({ subtotal_minor: '4500', total_minor: '5500' });

    const page = await kit.page(placed);
    expect(page).toContain('Add this');
    expect(page).toContain('15.00');
    expect(page).toContain('20.00');

    expect((await kit.accept(placed)).statusCode).toBe(303);
    const after = await kit.order_row(placed.orderId);
    expect(after).toMatchObject({ status: before['status'], subtotal_minor: '6500', discount_minor: '500', total_minor: '7000', delivery_minor: '1000' });
    expect(Number(after['version'])).toBeGreaterThan(Number(before['version']));
    expect(await lines(placed.orderId)).toEqual([expect.objectContaining({ unit: '4500' }), expect.objectContaining({ position: 1, variant_id: extra.variantId, unit: '2000', total: '2000' })]);
    expect(await available(extra.variantId)).toBe(4);
    expect(ledgerProblems('pending', BigInt(after['total_minor'] ?? '0'), { captured: 0n, corrected: 0n, refunded: 0n })).toEqual([]);

    const shipped = await kit.query<{ n: string }>('SELECT count(*)::text AS n FROM shipment_lines sl JOIN shipments s ON s.id = sl.shipment_id WHERE s.order_id = $1', [placed.orderId]);
    expect(shipped[0]?.n).toBe('2');
    const history = await kit.query('SELECT 1 FROM order_status_history WHERE order_id = $1 AND action = $2', [placed.orderId, 'offer_add']);
    expect(history).toHaveLength(1);
    expect(await kit.query('SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = $2', [placed.orderId, 'order.offer_added'])).toHaveLength(1);
    expect(await kit.query('SELECT 1 FROM outbox_events WHERE entity_id = $1 AND type = $2', [placed.orderId, 'order.line_added'])).toHaveLength(1);
  });

  it('adds once however often it is clicked', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    await kit.page(placed);
    const [first, second] = await Promise.all([kit.accept(placed), kit.accept(placed)]);
    expect([first.statusCode, second.statusCode].every((s) => s === 303 || s === 409)).toBe(true);
    await kit.accept(placed);
    expect(await lines(placed.orderId)).toHaveLength(2);
    expect(await available(extra.variantId)).toBe(4);
  });

  it('keeps the tax of a registered store adding up, on the terms the order was made with', async () => {
    const { shop, extra } = await kit.shop();
    await kit.query(
      `INSERT INTO store_tax_settings (store_id, registered, country, tax_number, rate, prices_include_tax, seller_name_ar, seller_address_ar)
       VALUES ($1, true, 'SA', '300000000000003', '15', false, 'متجر الاختبار', 'الرياض')`,
      [shop.storeId],
    );
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    const before = await kit.order_row(placed.orderId);
    await kit.query('UPDATE store_tax_settings SET rate = 5 WHERE store_id = $1', [shop.storeId]);
    await kit.page(placed);
    expect((await kit.accept(placed)).statusCode).toBe(303);
    const after = await kit.order_row(placed.orderId);
    // 20.00 less a quarter is 15.00, and 15 percent of that is 2.25 on top.
    expect((await lines(placed.orderId))[1]?.tax).toBe('225');
    expect(Number(after['tax_minor']) - Number(before['tax_minor'])).toBe(225);
    expect(Number(after['total_minor']) - Number(before['total_minor'])).toBe(1725);
    expect(Number(after['tax_added_minor']) - Number(before['tax_added_minor'])).toBe(225);
  });

  it('refuses once the order has moved on, and leaves it as it was', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    await kit.page(placed);
    for (const action of ['confirm', 'ship'] as const) await kit.pages.orders.perform(shop.owner, placed.orderId, { action });
    const refused = await kit.accept(placed);
    expect(refused.statusCode).toBe(409);
    expect(await lines(placed.orderId)).toHaveLength(1);
    expect(await available(extra.variantId)).toBe(5);
  });

  it('makes no offer to an order a gift card paid part of, and refuses the click (spec 18.14)', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    const client = await kit.pages.rig.catalog.stores.td.admin.connect();
    try {
      await client.query('SET session_replication_role = replica');
      await client.query('INSERT INTO order_gift_tenders (store_id, order_id, gift_card_id, amount_minor, at) SELECT store_id, id, gen_random_uuid(), 500, now() FROM orders WHERE id = $1', [placed.orderId]);
      await client.query('SET session_replication_role = DEFAULT');
    } finally {
      client.release();
    }
    expect(await kit.page(placed)).not.toContain('Add this');
    expect((await kit.accept(placed)).statusCode).toBe(409);
    expect(await lines(placed.orderId)).toHaveLength(1);
    expect(await available(extra.variantId)).toBe(5);
  });

  it('refuses an item that sold out in between, and changes nothing', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    await kit.page(placed);
    await kit.query('UPDATE inventory_levels SET available = 0 WHERE variant_id = $1', [extra.variantId]);
    expect((await kit.accept(placed)).statusCode).toBe(409);
    expect(await lines(placed.orderId)).toHaveLength(1);
    expect(await kit.order_row(placed.orderId)).toMatchObject({ total_minor: '5500' });
  });

  it('refuses a click for an offer that was never shown', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    expect((await kit.accept(placed)).statusCode).toBe(409);
    expect(await lines(placed.orderId)).toHaveLength(1);
  });
});

describe('UPS-3: a card order takes a linked order', () => {
  it('sends the shopper to payment for a new order of the offer at its price, and charges nothing by itself', async () => {
    const { shop, extra } = await kit.shop();
    await kit.offer(shop, extra);
    const placed = await kit.order(shop);
    await kit.paidByCard(placed.orderId);
    expect(await kit.page(placed)).toContain('Add this');

    const reply = await kit.accept(placed);
    expect(reply.statusCode, reply.body).toBe(303);
    expect(reply.location).toMatch(/^https:/u);
    // Nothing is charged and no order exists yet: the shopper is on the payment page, and the order is made when the money arrives.
    expect(await kit.query('SELECT 1 FROM orders WHERE store_id = $1', [shop.storeId])).toHaveLength(1);
    const [hold] = await kit.query<{ id: string; amount: string; currency: string; provider_ref: string }>(
      'SELECT id, amount_minor::text AS amount, currency, provider_ref FROM payment_holds WHERE store_id = $1',
      [shop.storeId],
    );
    // 15.00 for the offered item and its own delivery fee of 10.00.
    expect(hold?.amount).toBe('2500');
    expect(await lines(placed.orderId)).toHaveLength(1);
    const [view] = await kit.query<{ accepted_kind: string; accepted_order_id: string }>('SELECT accepted_kind, accepted_order_id FROM offer_views WHERE order_id = $1', [placed.orderId]);
    expect(view).toEqual({ accepted_kind: 'linked', accepted_order_id: hold?.id });
    expect((await kit.m27b.offers.list(shop.owner))[0]?.versions[0]).toMatchObject({ accepted: 1, revenueMinor: '0' });

    expect((await kit.accept(placed)).location).toBe(reply.location);
    expect(await kit.query('SELECT 1 FROM payment_holds WHERE store_id = $1', [shop.storeId])).toHaveLength(1);

    const paid = kit.card.notification({ type: 'captured', eventId: 'offer-1', providerRef: hold?.provider_ref ?? '', orderId: hold?.id ?? '', amountMinor: '2500', currency: hold?.currency ?? '' });
    await kit.payments.receiveNotification({ storeId: shop.storeId, method: 'card', ...paid });
    expect(await kit.order_row(hold?.id ?? '')).toMatchObject({ payment_method: 'card', subtotal_minor: '2000', discount_minor: '500', total_minor: '2500' });
    expect((await kit.m27b.offers.list(shop.owner))[0]?.versions[0]).toMatchObject({ accepted: 1, revenueMinor: '1500' });
  });
});
