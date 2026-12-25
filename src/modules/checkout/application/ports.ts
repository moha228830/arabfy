// What checkout's use cases need of a database, as questions in the module's own
// words. Every method runs on ONE store's transaction (the repository opens it, or
// the order does and passes it to the hold); none commits. Postgres answers them
// in infra/, and a test can answer them with anything.
import type { MethodTerms, PaymentSetup } from '../../orders/index.ts';
import type { AddonGroupFacts } from '../domain/addons.ts';
import type { QuantityRule } from '../domain/quantity.ts';

export type CouponKind = 'percent' | 'fixed';

/** A variant as the shopper's cart and a quote need it: its price now, and whether it can be bought. */
export interface VariantFacts {
  readonly variantId: string;
  readonly productId: string;
  readonly productHandle: string;
  /** Can be bought: the product is active with a variant (spec 9.1), and this variant is neither archived nor switched off (spec 18.2). */
  readonly published: boolean;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  readonly priceMinor: bigint;
  /** null: the stock is not tracked, so it never runs out. */
  readonly available: number | null;
  readonly imageSrc: string | null;
  /** Sold before it is in stock (spec 18.5, CAT-20): an empty shelf does not refuse it. */
  readonly preorder: boolean;
  readonly preorderExpectedOn: string | null;
  readonly rule: QuantityRule;
  /** The unit a weight product counts in; '' for a piece. */
  readonly unitAr: string;
  readonly unitEn: string;
}

export interface ZoneRecord {
  readonly id: string;
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: bigint;
  readonly freeThresholdMinor: bigint | null;
  readonly active: boolean;
  /** Removed by the merchant: the row stays for the orders that name it, and nothing else reads it. */
  readonly archived: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ZoneFields {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly feeMinor: bigint;
  readonly freeThresholdMinor: bigint | null;
  readonly active: boolean;
}

export interface CouponRecord {
  readonly id: string;
  readonly code: string;
  readonly kind: CouponKind;
  /** Decimal text with four decimals, for a percent coupon; null for a fixed one. */
  readonly percent: string | null;
  readonly amountMinor: bigint | null;
  readonly maxUses: number | null;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** A coupon with how many orders hold it now (redemptions not given back). */
export interface CouponListed extends CouponRecord {
  readonly usedCount: number;
}

export interface CouponFields {
  readonly code: string;
  readonly kind: CouponKind;
  readonly percent: string | null;
  readonly amountMinor: bigint | null;
  readonly maxUses: number | null;
  readonly expiresAt: Date | null;
}

/** A row of store_payment_methods. */
export interface MethodRow extends MethodTerms {
  readonly version: number;
}

export interface CodSettings {
  readonly enabled: boolean;
  readonly feeMinor: bigint;
}

/** What the order transaction's pricing reads and writes (the `CheckoutHold`). */
export interface HoldData {
  /** The store's currency. A store without a profile has none: that is a bug, not a refusal. */
  currency(): Promise<string | undefined>;
  variants(ids: readonly string[]): Promise<readonly VariantFacts[]>;
  /** The add-on groups of these products, each with its options, in the merchant's order. */
  addonGroups(productIds: readonly string[]): Promise<readonly AddonGroupFacts[]>;
  /** The most of one line an order may hold: the merchant's setting, else the default. The cart keeps to it so the page never shows a total the order refuses. */
  lineQuantityCap(): Promise<number>;
  zone(id: string): Promise<ZoneRecord | undefined>;
  activeZoneCount(): Promise<number>;
  /** What decides how a shopper may pay: the instructions, the gateway, and the store's rows of payment methods (spec 18.3). */
  paymentSetup(): Promise<PaymentSetup>;
  /** The coupon with this code (any case), its row locked FOR UPDATE until the transaction ends. */
  lockCouponByCode(code: string): Promise<CouponRecord | undefined>;
  /** The same coupon without the lock: for a preview, which counts nothing and so must not queue behind (or ahead of) an order. */
  couponByCode(code: string): Promise<CouponRecord | undefined>;
  /** Redemptions of the coupon not given back. Read AFTER the lock, in a statement of its own. */
  heldUses(couponId: string): Promise<number>;
  /** Records the redemption; false when the order already has one. */
  holdCoupon(input: { readonly couponId: string; readonly orderId: string; readonly discountMinor: bigint; readonly at: Date }): Promise<boolean>;
  /** Marks the order's redemption given back; false when there was none or it was already given back. */
  releaseCoupon(orderId: string, at: Date): Promise<boolean>;
}

export interface CartLineRow {
  readonly variantId: string;
  readonly quantity: number;
  /** '' for a line without add-ons or a note (see domain/addons.ts). */
  readonly lineKey: string;
  readonly addonOptionIds: readonly string[];
  readonly note: string;
}

/** A line of a cart: the variant and the key that tells its add-ons and note from another line's. */
export interface LineRef {
  readonly variantId: string;
  readonly lineKey: string;
}

/** The shopper's cart. */
export interface CartData {
  /** The cart with this token hash, its row locked: one change at a time per cart. */
  lockCart(tokenHash: string): Promise<{ readonly id: string } | undefined>;
  createCart(input: { readonly id: string; readonly tokenHash: string; readonly at: Date }): Promise<void>;
  touchCart(cartId: string, at: Date): Promise<void>;
  /** In the order the lines were added, which is the order of `cart.items` in the theme. */
  lines(cartId: string): Promise<readonly CartLineRow[]>;
  /** Adds `quantity` to the line, making it when it is not there. */
  addToLine(input: LineRef & { readonly cartId: string; readonly addonOptionIds: readonly string[]; readonly note: string; readonly quantity: number; readonly at: Date }): Promise<void>;
  setLine(input: LineRef & { readonly cartId: string; readonly quantity: number; readonly at: Date }): Promise<void>;
  removeLines(cartId: string, lines: readonly LineRef[]): Promise<void>;
  /** Deletes carts idle since before `before`, with their lines; how many went. */
  deleteIdleCarts(before: Date): Promise<number>;
}

/** The merchant's side: coupons, zones, the cash-on-delivery fee. */
export interface MerchantData {
  listCoupons(after: string | undefined, limit: number): Promise<readonly CouponListed[]>;
  coupon(id: string): Promise<CouponListed | undefined>;
  insertCoupon(id: string, fields: CouponFields, at: Date): Promise<void>;
  updateCoupon(id: string, fields: CouponFields, at: Date): Promise<boolean>;
  deleteCoupon(id: string): Promise<boolean>;

  listZones(after: string | undefined, limit: number): Promise<readonly ZoneRecord[]>;
  activeZones(): Promise<readonly ZoneRecord[]>;
  insertZone(id: string, fields: ZoneFields, at: Date): Promise<void>;
  updateZone(id: string, fields: ZoneFields, at: Date): Promise<boolean>;
  /** Archives the zone: it is no longer offered or listed, and its row stays. False when there is none, or it was already archived. */
  archiveZone(id: string, at: Date): Promise<boolean>;

  /** The store's own rows of payment methods; a method it never set is not in the answer. */
  paymentMethodRows(): Promise<readonly MethodRow[]>;
  /** Writes the rows given, whole, and counts the save in each one's version. */
  savePaymentMethods(rows: readonly Omit<MethodRow, 'version'>[], at: Date): Promise<void>;
  /** The older route's view of the fee: its own two columns of checkout_settings, kept as the route has always answered. */
  codSettings(): Promise<CodSettings>;
  /** The older route's save: the cod fee, in its older columns (a version still running reads them) and in the cod row. */
  saveCodSettings(settings: CodSettings, at: Date): Promise<void>;
}

export interface CheckoutTx extends HoldData, CartData, MerchantData {}

/** How the module's data is reached when no order's transaction is open. */
export interface CheckoutRepository {
  inStore<T>(storeId: string, fn: (tx: CheckoutTx) => Promise<T>): Promise<T>;
  /** The stores that have a cart idle since before `before` (read with the platform role: the sweeper's list). */
  storesWithIdleCarts(before: Date): Promise<readonly string[]>;
}

/** Binds the data methods to a transaction somebody else opened (the order's); `Scope` is that transaction as the driver calls it. */
export type HoldDataFactory<Scope> = (scope: Scope, storeId: string) => HoldData;

/** The store host's directory: the store a subdomain names, and its status. */
export interface StoreDirectory {
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}
