// What the offer tests stand on: the review tests' composed program with a second product to offer, orders placed on
// the real checkout page, and the offer's card and click on the order's own page.
import { startReviews, type ReviewsKit, type Shop } from '../reviews/kit.ts';
import { CHECKOUT_HOST } from '../checkout-pages/kit.ts';
import { makeVariant } from '../checkout/kit.ts';

export type { Shop };

export interface Product {
  readonly productId: string;
  readonly variantId: string;
}

export interface Placed {
  readonly orderId: string;
  /** The order's own page on the checkout host. */
  readonly path: string;
}

export interface OffersKit extends ReviewsKit {
  /** A shop with a second product (20.00, five in stock) to offer. */
  shop(): Promise<{ readonly shop: Shop; readonly extra: Product }>;
  product(shop: Shop, priceMinor?: bigint, stock?: number): Promise<Product>;
  /** An active offer of the product at 25 percent for any order, unless said otherwise. */
  offer(shop: Shop, extra: Product, input?: Readonly<Record<string, unknown>>): Promise<string>;
  order(shop: Shop): Promise<Placed>;
  page(placed: Placed, language?: 'ar' | 'en'): Promise<string>;
  accept(placed: Placed): Promise<{ readonly statusCode: number; readonly location: string; readonly body: string }>;
  /** Marks an order as one paid by card (set-up only: paying is tested in test/payments). */
  paidByCard(orderId: string): Promise<void>;
  order_row(orderId: string): Promise<Readonly<Record<string, string>>>;
}

export async function startOffers(): Promise<OffersKit> {
  const base = await startReviews();
  const { pages, m27b } = base;
  const query: ReviewsKit['query'] = (text, values) => base.query(text, values);
  const product = (shop: Shop, priceMinor = 2000n, stock = 5): Promise<Product> => makeVariant(pages.rig, shop, { priceMinor, stock });
  return {
    ...base,
    product,
    async shop() {
      const shop = await pages.shop();
      return { shop, extra: await product(shop) };
    },
    async offer(shop, extra, input = {}) {
      const created = await m27b.offers.create(shop.owner, { name: 'عرض', trigger: { kind: 'any' }, versions: [{ productId: extra.productId, percent: 25, headlineAr: 'أضف هذا', headlineEn: 'Add this' }], ...input });
      await m27b.offers.activate(shop.owner, created.id);
      return created.id;
    },
    async order(shop) {
      const { orderId } = await base.buy(shop);
      const [row] = await query<{ tracking_token: string }>('SELECT tracking_token FROM orders WHERE id = $1', [orderId]);
      return { orderId, path: `/o/${shop.subdomain}/${row?.tracking_token ?? ''}` };
    },
    page: async (placed, language = 'en') => (await pages.get(CHECKOUT_HOST, placed.path, { 'accept-language': language })).body,
    async accept(placed) {
      const reply = await base.postRaw(`${placed.path}/offer`, '');
      return { statusCode: reply.statusCode, location: reply.headers['location'] ?? '', body: reply.body };
    },
    async paidByCard(orderId) {
      await query("INSERT INTO store_payment_methods (store_id, method, enabled, version) SELECT store_id, 'card', true, 1 FROM orders WHERE id = $1 ON CONFLICT (store_id, method) DO UPDATE SET enabled = true", [orderId]);
      const client = await pages.rig.catalog.stores.td.admin.connect();
      try {
        await client.query('SET session_replication_role = replica');
        await client.query("UPDATE orders SET payment_method = 'card', payment_status = 'collected', status = 'confirmed' WHERE id = $1", [orderId]);
        await client.query('SET session_replication_role = DEFAULT');
      } finally {
        client.release();
      }
    },
    async order_row(orderId) {
      const [row] = await query<Record<string, string>>(
        'SELECT status, payment_method, subtotal_minor::text, discount_minor::text, total_minor::text, tax_minor::text, tax_added_minor::text, tax_lines_minor::text, delivery_minor::text, version::text FROM orders WHERE id = $1',
        [orderId],
      );
      return row ?? {};
    },
  };
}
