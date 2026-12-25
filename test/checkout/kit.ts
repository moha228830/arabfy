// Shared set-up for the checkout tests: a real database, a fixed clock, the
// catalog (to make products with variants, prices and stock), the checkout
// service as the storefront and the panel use it, and the `CheckoutHold` as
// orders will call it, on a transaction the test opens for the store.
import { randomUUID } from 'node:crypto';
import type { FixedClock } from '../../src/kernel/clock.ts';
import type { Actor } from '../../src/kernel/actor.ts';
import type { Tx } from '../../src/kernel/db/index.ts';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { createCheckoutHold, createCheckoutService, type CheckoutService } from '../../src/modules/checkout/index.ts';
import type { CheckoutHold, Quote, QuoteRequest } from '../../src/modules/checkout/domain/quote.ts';
import { createPostgresCheckout, postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import type { CatalogService } from '../../src/modules/catalog/index.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from '../catalog/kit.ts';

export interface CheckoutShop extends Shop {
  readonly subdomain: string;
  /** The Host header of the store's storefront. */
  readonly host: string;
}

export interface MadeVariant {
  readonly productId: string;
  readonly variantId: string;
}

export interface CheckoutRig {
  readonly catalog: CatalogRig;
  readonly clock: FixedClock;
  readonly hold: CheckoutHold<Tx>;
  readonly service: CheckoutService;
  newShop(currency?: CurrencyCode): Promise<CheckoutShop>;
  /** `priceAndHold` on a transaction of its own that commits, the way orders will call it inside theirs. */
  priceAndHold(shop: Shop, orderId: string, request: QuoteRequest): Promise<Quote>;
  releaseHold(shop: Shop, orderId: string): Promise<void>;
  /** Runs `fn` in ONE transaction of the store: the way to hold two things together, or to see an uncommitted hold. */
  inTransaction<T>(shop: Shop, fn: (tx: Tx) => Promise<T>): Promise<T>;
  setPrice(shop: Shop, variant: MadeVariant, priceMinor: bigint): Promise<void>;
  setCodFee(shop: Shop, enabled: boolean, feeMinor: bigint): Promise<void>;
  close(): Promise<void>;
}

export const STORES_DOMAIN = 'stores.localhost';

export async function createCheckoutRig(): Promise<CheckoutRig> {
  const catalog = await createCatalogRig();
  const { td, clock } = catalog.stores;
  const hold = createCheckoutHold({ data: postgresHoldData, clock });
  const service = createCheckoutService({
    repository: createPostgresCheckout(td.db),
    stores: { resolve: (subdomain) => td.db.resolveStore(subdomain) },
    clock,
  });
  return {
    catalog,
    clock,
    hold,
    service,
    async newShop(currency = 'SAR') {
      const shop = await makeShop(catalog);
      await td.admin.query('UPDATE store_profile SET currency = $2 WHERE store_id = $1', [shop.storeId, currency]);
      const r = await td.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [shop.storeId]);
      const subdomain = r.rows[0]?.subdomain;
      if (subdomain === undefined) throw new Error('the store has no subdomain');
      return { ...shop, subdomain, host: `${subdomain}.${STORES_DOMAIN}` };
    },
    priceAndHold: (shop, orderId, request) => td.db.withStore(shop.storeId, (tx) => hold.on(tx, shop.storeId).priceAndHold(orderId, request)),
    releaseHold: (shop, orderId) => td.db.withStore(shop.storeId, (tx) => hold.on(tx, shop.storeId).releaseHold(orderId)),
    inTransaction: (shop, fn) => td.db.withStore(shop.storeId, fn),
    async setPrice(shop, variant, priceMinor) {
      await catalog.catalog.updateVariant(shop.owner, variant.productId, variant.variantId, { priceMinor: priceMinor.toString() });
    },
    async setCodFee(shop, enabled, feeMinor) {
      await service.saveCheckoutSettings(shop.owner, { codFeeEnabled: enabled, codFeeMinor: feeMinor.toString() });
    },
    close: () => td.drop(),
  };
}

export interface VariantSpec {
  readonly priceMinor: bigint;
  /** A number tracks the stock at that count; undefined leaves it untracked (unlimited). */
  readonly stock?: number;
  /** false leaves the product a draft (never published). */
  readonly publish?: boolean;
}

/** A product with ONE variant at `priceMinor`, published unless the spec says not, made through the catalog's own use cases. */
export async function makeVariantVia(catalog: CatalogService, owner: Actor, spec: VariantSpec): Promise<MadeVariant> {
  const product = await catalog.createProduct(owner, { titleAr: 'قميص', titleEn: 'Shirt', handle: `p-${randomUUID().slice(0, 8)}` });
  await catalog.setOptions(owner, product.id, [{ nameAr: 'المقاس', nameEn: 'Size', valuesAr: ['واحد'], valuesEn: ['One'] }]);
  const made = await catalog.generateVariants(owner, product.id, { priceMinor: spec.priceMinor.toString() });
  const variant = made.variants[0];
  if (variant === undefined) throw new Error('the product has no variant');
  if (spec.stock !== undefined) await catalog.setStock(owner, { variantId: variant.id, available: spec.stock });
  if (spec.publish !== false) await catalog.publishProduct(owner, product.id);
  return { productId: product.id, variantId: variant.id };
}

export function makeVariant(rig: CheckoutRig, shop: Shop, spec: VariantSpec): Promise<MadeVariant> {
  return makeVariantVia(rig.catalog.catalog, shop.owner, spec);
}

export async function archive(rig: CheckoutRig, shop: Shop, variant: MadeVariant): Promise<void> {
  await rig.catalog.catalog.archiveProduct(shop.owner, variant.productId);
}

export async function seedZone(
  rig: CheckoutRig,
  shop: Shop,
  zone: { readonly feeMinor: bigint; readonly freeThresholdMinor?: bigint; readonly active?: boolean; readonly nameEn?: string },
): Promise<string> {
  const id = randomUUID();
  await rig.catalog.stores.td.admin.query(
    'INSERT INTO delivery_zones (store_id, id, name_en, fee_amount, free_threshold, active) VALUES ($1, $2, $3, $4, $5, $6)',
    [shop.storeId, id, zone.nameEn ?? 'Riyadh', zone.feeMinor.toString(), zone.freeThresholdMinor?.toString() ?? null, zone.active ?? true],
  );
  return id;
}

export interface CouponSeed {
  readonly code: string;
  readonly kind: 'percent' | 'fixed';
  readonly percent?: string;
  readonly amountMinor?: bigint;
  readonly maxUses?: number;
  readonly expiresAt?: Date;
}

export async function seedCoupon(rig: CheckoutRig, shop: Shop, coupon: CouponSeed): Promise<string> {
  const id = randomUUID();
  await rig.catalog.stores.td.admin.query(
    'INSERT INTO coupons (store_id, id, code, kind, percent, amount, max_uses, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [shop.storeId, id, coupon.code, coupon.kind, coupon.percent ?? null, coupon.amountMinor?.toString() ?? null, coupon.maxUses ?? null, coupon.expiresAt ?? null],
  );
  return id;
}

/** Redemptions of a coupon that have not been given back: what counts against its limit. */
export async function heldUses(rig: CheckoutRig, couponId: string): Promise<number> {
  const r = await rig.catalog.stores.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM coupon_redemptions WHERE coupon_id = $1 AND released_at IS NULL', [couponId]);
  return Number(r.rows[0]?.n ?? 0);
}

export type { Actor };
