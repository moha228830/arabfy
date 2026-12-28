// OffersRepository on Postgres through the kernel's withStore (the app role, row level security on). The reads that price
// a line are the checkout's own, given by the composition root on the same transaction.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { LinePricing, MerchantOffersTx, OfferOrder, OffersRepository, ShopperOffersTx } from '../application/ports.ts';
import type { VersionCode } from '../domain/offer.ts';
import type { IssueSingleUseCode } from '../../checkout/index.ts';
import type { AddOfferLine, PaymentStatus } from '../../orders/index.ts';
import { merchantOffers, readOffers } from './merchant-sql.ts';

export type PricingOn = (tx: Tx, storeId: string) => LinePricing;

/** The writes of tables other modules own, each on this module's own transaction. */
export interface OfferOwners {
  readonly addOfferLine: AddOfferLine<Tx>;
  readonly issueSingleUseCode: IssueSingleUseCode<Tx>;
}

/** A linked order is paid within its hold; the code that prices it need not outlive a day. */
const CODE_LIFE_MS = 24 * 60 * 60 * 1000;

interface OrderRow {
  readonly id: string;
  readonly number: string;
  readonly created_at: Date;
  readonly status: string;
  readonly payment_method: string;
  readonly payment_status: PaymentStatus;
  readonly paid_with_rewards: boolean;
  readonly fulfilment_status: string;
  readonly currency: string;
  readonly language: 'ar' | 'en';
  readonly contact_name: string;
  readonly phone: string;
  readonly contact_email: string;
  readonly city: string | null;
  readonly line1: string | null;
  readonly line2: string | null;
  readonly notes: string | null;
  readonly zone_id: string | null;
  readonly zone_name_ar: string;
  readonly zone_name_en: string;
  readonly tax_registered: boolean;
  readonly tax_rate: string;
  readonly tax_inclusive: boolean;
  readonly tax_country: string;
  readonly tax_number: string;
  readonly seller_name_ar: string;
  readonly seller_name_en: string;
  readonly seller_address_ar: string;
  readonly seller_address_en: string;
}

async function orderByToken(tx: Tx, storeId: string, token: string, lock: boolean): Promise<OfferOrder | undefined> {
  const found = await sql<OrderRow>`
    SELECT o.id, o.number, o.created_at, o.status, o.payment_method, o.payment_status, o.fulfilment_status, o.currency, o.language, o.contact_name, o.phone, o.contact_email,
           a.city, a.line1, a.line2, a.notes, o.zone_id, o.zone_name_ar, o.zone_name_en, o.tax_registered, o.tax_rate::text AS tax_rate, o.tax_inclusive, o.tax_country, o.tax_number,
           o.seller_name_ar, o.seller_name_en, o.seller_address_ar, o.seller_address_en,
           (EXISTS (SELECT 1 FROM order_gift_tenders g WHERE g.store_id = o.store_id AND g.order_id = o.id)
            OR EXISTS (SELECT 1 FROM loyalty_redemptions r WHERE r.store_id = o.store_id AND r.order_id = o.id)) AS paid_with_rewards
      FROM orders o LEFT JOIN order_addresses a ON a.store_id = o.store_id AND a.order_id = o.id
     WHERE o.store_id = ${storeId} AND o.tracking_token = ${token}
     ${lock ? sql`FOR UPDATE OF o` : sql``}`.execute(tx);
  const row = found.rows[0];
  if (row === undefined) return undefined;
  const lines = await sql<{ variant_id: string; product_id: string }>`SELECT variant_id, product_id FROM order_lines WHERE store_id = ${storeId} AND order_id = ${row.id}`.execute(tx);
  const productIds = lines.rows.map((l) => l.product_id);
  const categories = await sql<{ collection_id: string }>`SELECT DISTINCT collection_id FROM catalog_collection_products WHERE store_id = ${storeId} AND product_id = ANY(${productIds}::uuid[])`.execute(tx);
  return {
    id: row.id,
    number: Number(row.number),
    createdAt: row.created_at,
    status: row.status,
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    paidWithRewards: row.paid_with_rewards,
    fulfilmentStatus: row.fulfilment_status,
    currency: row.currency,
    language: row.language,
    name: row.contact_name,
    phone: row.phone,
    email: row.contact_email,
    address: { city: row.city ?? '', line1: row.line1 ?? '', line2: row.line2 ?? '', notes: row.notes ?? '' },
    zone: row.zone_id === null ? undefined : { id: row.zone_id, nameAr: row.zone_name_ar, nameEn: row.zone_name_en },
    tax: row.tax_registered
      ? { rate: row.tax_rate, inclusive: row.tax_inclusive, country: row.tax_country, taxNumber: row.tax_number, sellerNameAr: row.seller_name_ar, sellerNameEn: row.seller_name_en, sellerAddressAr: row.seller_address_ar, sellerAddressEn: row.seller_address_en }
      : undefined,
    variantIds: new Set(lines.rows.map((l) => l.variant_id)),
    productIds: new Set(productIds),
    categoryIds: new Set(categories.rows.map((c) => c.collection_id)),
  };
}

function shopperOffers(tx: Tx, storeId: string, pricing: LinePricing, owners: OfferOwners): ShopperOffersTx {
  return {
    variants: (ids) => pricing.variants(ids),
    addonGroups: (ids) => pricing.addonGroups(ids),
    lineQuantityCap: () => pricing.lineQuantityCap(),
    taxFacts: (ids) => pricing.taxFacts(ids),
    order: (token, lock) => orderByToken(tx, storeId, token, lock),
    async view(orderId) {
      const r = await sql<{ offer_id: string; version: VersionCode; accepted_kind: 'same_order' | 'linked' | null; accepted_order_id: string | null }>`
        SELECT offer_id, version, accepted_kind, accepted_order_id FROM offer_views WHERE store_id = ${storeId} AND order_id = ${orderId}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : { offerId: row.offer_id, version: row.version, acceptedKind: row.accepted_kind, acceptedOrderId: row.accepted_order_id };
    },
    liveOffers: () => readOffers(tx, storeId, { status: 'active' }),
    offer: async (id) => (await readOffers(tx, storeId, { id }))[0],
    async recordShown(orderId, offerId, version, at) {
      await sql`INSERT INTO offer_views (store_id, order_id, offer_id, version, shown_at) VALUES (${storeId}, ${orderId}, ${offerId}, ${version}, ${at}) ON CONFLICT DO NOTHING`.execute(tx);
    },
    async markAccepted(orderId, kind, acceptedOrderId, amountMinor, at) {
      await sql`
        UPDATE offer_views SET accepted_at = ${at}, accepted_kind = ${kind}, accepted_order_id = ${acceptedOrderId}, amount_minor = ${amountMinor.toString()}::bigint
         WHERE store_id = ${storeId} AND order_id = ${orderId} AND accepted_at IS NULL`.execute(tx);
    },
    async firstVariant(productId) {
      const r = await sql<{ id: string }>`SELECT id FROM catalog_variants WHERE store_id = ${storeId} AND product_id = ${productId} ORDER BY position, id LIMIT 1`.execute(tx);
      return r.rows[0]?.id;
    },
    async addLine(order, line, at) {
      try {
        await owners.addOfferLine(tx, storeId, order, line, at);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('catalog.out_of_stock')) throw new AppError('conflict', 'offers.not_available', { cause: error });
        throw error;
      }
    },
    async linkedDiscount(order, productId, percent, at) {
      // One code per order, however often the button is pressed.
      const code = `OFFER-${order.id.replaceAll('-', '').toUpperCase()}`;
      await owners.issueSingleUseCode(tx, storeId, { code, title: `Offer after order ${order.number}`, percent, expiresAt: new Date(at.getTime() + CODE_LIFE_MS), productIds: [productId], at });
      return code;
    },
  };
}

export function createPostgresOffers(db: Database, pricingOn: PricingOn, owners: OfferOwners): OffersRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn({ ...(merchantOffers(tx, storeId) satisfies MerchantOffersTx), ...shopperOffers(tx, storeId, pricingOn(tx, storeId), owners) })),
    async storeOf(subdomain) {
      const store = await db.resolveStore(subdomain);
      return store === undefined || store.status === 'deleted' ? undefined : { id: store.id, subdomain };
    },
  };
}
