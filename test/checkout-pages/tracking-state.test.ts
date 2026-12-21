// The tracking page follows the order (spec 10.4): its heading says what the order is now, in the shopper's
// language, and the courier and shipment number the merchant typed at «سلّم للتوصيل» are shown, escaped.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

async function place(): Promise<{ readonly tracking: string; readonly id: string }> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: freshPhone() }));
  const r = await kit.rig.catalog.stores.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [shop.storeId]);
  return { tracking: String(reply.headers['location']), id: r.rows[0]?.id ?? '' };
}

/** Sets what the state machines would only reach move by move: a page test needs the state, not the way to it. */
async function setOrder(id: string, set: string, values: readonly string[]): Promise<void> {
  const client = await kit.rig.catalog.stores.td.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL session_replication_role = 'replica'");
    await client.query(`UPDATE orders SET ${set} WHERE id = $1`, [id, ...values]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const leadOf = (html: string): string => /<p class="lead">([^<]*)<\/p>/u.exec(html)?.[1] ?? '';
const cardOf = (html: string): string => /<p class="status">([^<]*)<\/p>/u.exec(html)?.[1] ?? '';

interface Case {
  readonly status: string;
  readonly fulfilment: string;
  readonly ar: string;
  readonly en: string;
  /** The title of the card under the lead: what the order is now, not the greeting of the moment the store confirmed it. */
  readonly card: { readonly ar: string; readonly en: string };
}

const CASES: readonly Case[] = [
  { status: 'pending_confirmation', fulfilment: 'unfulfilled', ar: 'شكرًا لك، استلمنا طلبك', en: 'Thank you, we received your order', card: { ar: 'استلمنا طلبك وننتظر تأكيد المتجر', en: 'Waiting for the store to confirm your order' } },
  { status: 'confirmed', fulfilment: 'unfulfilled', ar: 'أكّد المتجر طلبك', en: 'The store confirmed your order', card: { ar: 'أكّد المتجر طلبك', en: 'The store confirmed your order' } },
  { status: 'confirmed', fulfilment: 'preparing', ar: 'أكّد المتجر طلبك', en: 'The store confirmed your order', card: { ar: 'المتجر يجهّز طلبك', en: 'The store is preparing your order' } },
  { status: 'confirmed', fulfilment: 'out_for_delivery', ar: 'طلبك في الطريق إليك', en: 'Your order is on its way', card: { ar: 'طلبك في الطريق إليك', en: 'Your order is on its way' } },
  { status: 'confirmed', fulfilment: 'delivered', ar: 'وصل طلبك', en: 'Your order was delivered', card: { ar: 'تم تسليم الطلب', en: 'Order delivered' } },
  { status: 'completed', fulfilment: 'delivered', ar: 'وصل طلبك', en: 'Your order was delivered', card: { ar: 'اكتمل الطلب', en: 'Order completed' } },
  { status: 'confirmed', fulfilment: 'delivery_failed', ar: 'تعذّر تسليم طلبك', en: 'We could not deliver your order', card: { ar: 'تعذّر تسليم الطلب', en: 'The order could not be delivered' } },
  { status: 'returned', fulfilment: 'returned_to_merchant', ar: 'أُرجع طلبك', en: 'Your order was returned', card: { ar: 'أُرجع الطلب', en: 'Order returned' } },
  { status: 'rejected', fulfilment: 'unfulfilled', ar: 'لم يقبل المتجر طلبك', en: 'The store did not accept your order', card: { ar: 'رفض المتجر الطلب', en: 'The store rejected the order' } },
  { status: 'expired', fulfilment: 'unfulfilled', ar: 'انتهت مهلة تأكيد طلبك', en: 'The time to confirm your order ran out', card: { ar: 'انتهت مهلة تأكيد الطلب', en: 'The confirmation time ran out' } },
  { status: 'cancelled', fulfilment: 'unfulfilled', ar: 'أُلغي طلبك', en: 'Your order was cancelled', card: { ar: 'أُلغي الطلب', en: 'Order cancelled' } },
];

describe('the heading of the tracking page follows the order', () => {
  for (const c of CASES) {
    it(`${c.status} / ${c.fulfilment}, in both languages`, async () => {
      const placed = await place();
      const payment = c.status === 'completed' ? 'collected' : ['rejected', 'expired', 'cancelled', 'returned'].includes(c.status) ? 'voided' : 'pending';
      const attempts = c.fulfilment === 'unfulfilled' || c.fulfilment === 'preparing' ? '0' : '1';
      await setOrder(placed.id, 'status = $2, fulfilment_status = $3, delivery_attempts = $4, payment_status = $5', [c.status, c.fulfilment, attempts, payment]);
      for (const language of ['ar', 'en'] as const) {
        const reply = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': language });
        expect(reply.statusCode).toBe(200);
        const lead = leadOf(reply.body);
        expect(lead, `${language} ${c.status}/${c.fulfilment}`).toContain(c[language]);
        expect(cardOf(reply.body), `card title, ${language} ${c.status}/${c.fulfilment}`).toBe(c.card[language]);
        if (c.status !== 'pending_confirmation') expect(reply.body).not.toContain(language === 'ar' ? 'استلمنا طلبك' : 'we received your order');
      }
    });
  }
});

describe('the courier and the shipment number', () => {
  it('are shown when the merchant typed them, and escaped', async () => {
    const placed = await place();
    await setOrder(placed.id, "status = 'confirmed', fulfilment_status = 'out_for_delivery', delivery_attempts = 1, courier_name = $2, courier_tracking = $3", ['Aramex <b>X</b>', 'AB-123&456']);
    const en = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': 'en' });
    expect(en.body).toContain('Aramex &lt;b&gt;X&lt;/b&gt;');
    expect(en.body).toContain('AB-123&amp;456');
    expect(en.body).not.toContain('<b>X</b>');
    expect(en.body).toContain('Courier');
    const ar = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': 'ar' });
    expect(ar.body).toContain('شركة التوصيل');
    expect(ar.body).toContain('رقم الشحنة');
    expect(ar.body).toContain('AB-123&amp;456');
  });

  it('show only what is there, and nothing at all when the merchant typed neither', async () => {
    const placed = await place();
    const bare = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': 'en' });
    expect(bare.body).not.toContain('Courier');
    expect(bare.body).not.toContain('Shipment number');
    await setOrder(placed.id, "courier_tracking = 'ZX-9'", []);
    const only = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': 'en' });
    expect(only.body).toContain('ZX-9');
    expect(only.body).not.toContain('Courier');
  });
});
