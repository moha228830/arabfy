// What checkout's use cases need of a database, as questions in the module's own
// words. Every method runs on ONE store's transaction (the repository opens it, or
// the order does and passes it to the hold); none commits. Postgres answers them
// in infra/, and a test can answer them with anything.
import type { MethodTerms, PaymentSetup } from '../../orders/index.ts';
import type { TaxSetup } from '../../tax/index.ts';
import type { AddonGroupFacts } from '../domain/addons.ts';
import type { QuantityRule } from '../domain/quantity.ts';

import type { CollectionsOf, DiscountKind, DiscountTerms } from '../domain/discounts.ts';
import type { ParsedCoupon } from '../domain/merchant-input.ts';
import type { ShippingMerchantData, ShippingReads, SlotHold } from './shipping-ports.ts';

export type CouponKind = DiscountKind;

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
  /** The variant's weight, for the shipping rate; null when the merchant never gave one. */
  readonly weightGrams: number | null;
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

/**
 * A discount as the store keeps it (spec 18.6): what it does (`DiscountTerms`) and who may use it and when. The coupons of
 * before are the ones with a code, a percent or a fixed amount, no condition and no scope.
 */
export interface CouponRecord extends DiscountTerms {
  readonly maxUses: number | null;
  /** How many orders hold it now: uses not given back. Moved by the database in one conditional update. */
  readonly usedCount: number;
  readonly startsAt: Date | null;
  readonly expiresAt: Date | null;
  /** Switched off by the merchant: it applies to nothing and its code is unknown to the shopper. */
  readonly active: boolean;
  /** Applied to every cart that qualifies, with no code. */
  readonly automatic: boolean;
  readonly minSubtotalMinor: bigint | null;
  readonly minQuantity: number | null;
  readonly firstOrderOnly: boolean;
  readonly segmentId: string | null;
  readonly perCustomerLimit: number | null;
  readonly updatedAt: Date;
}

/** A discount with how many orders hold it now: the same record. */
export type CouponListed = CouponRecord;

export type CouponFields = ParsedCoupon;

/** What the orders of a phone say of its customer, for the conditions that depend on who is buying. */
export interface CustomerStanding {
  readonly ordersCount: number;
  readonly spentMinor: bigint;
  readonly lastOrderAt: Date | null;
  readonly tags: readonly string[];
  readonly cities: readonly string[];
}

/** What choosing the discounts for a cart reads. Nothing here writes or locks: a preview uses the same questions. */
export interface DiscountReads {
  /** The discount with this code (any case, any state) when a code is given, and every active automatic discount. */
  discountsFor(code: string | undefined): Promise<readonly CouponRecord[]>;
  /** The standing of the customer with this phone in this store: the orders it placed, as a segment reads them. A phone never seen has none. */
  customerStanding(phone: string): Promise<CustomerStanding>;
  /** The stored rules of the segments (JSON, read by the customers module). */
  segmentRules(ids: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
  /** How many uses of each discount this phone holds now. */
  customerUses(phone: string, couponIds: readonly string[]): Promise<ReadonlyMap<string, number>>;
  /** The collections each of these products is in. */
  collectionsOf(productIds: readonly string[]): Promise<CollectionsOf>;
}

/** Why a use could not be taken. */
export type UseRefused = { readonly couponId: string; readonly why: 'used_up' | 'customer_limit' };

/** A row of store_payment_methods. */
export interface MethodRow extends MethodTerms {
  readonly version: number;
}

/** The tax a store charges and the products it exempts, as pricing reads them. */
export interface TaxFacts {
  readonly setup: TaxSetup | undefined;
  readonly exemptProductIds: ReadonlySet<string>;
}

export interface CodSettings {
  readonly enabled: boolean;
  readonly feeMinor: bigint;
}

/** What the order transaction's pricing reads and writes (the `CheckoutHold`). */
export interface HoldData extends DiscountReads, ShippingReads, SlotHold {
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
  /** What tax this store prices with (none when it is not registered) and which of these products it exempts (spec 18.8). */
  taxFacts(productIds: readonly string[]): Promise<TaxFacts>;
  /**
   * Records the order's discounts and takes one use of each, every use ONE conditional update of the discount's own counter
   * (no row is read first and none is locked, so two orders at once can not both take the last use). `primaryId` is the discount
   * the order is filed under. Answers what refused when a limit was reached, and the order is not held; nothing when it was.
   */
  holdDiscounts(input: {
    readonly orderId: string;
    readonly phone: string;
    readonly primaryId: string;
    /** What the discounts took off the lines (a waived delivery is not in it). */
    readonly discountMinor: bigint;
    readonly applied: readonly { readonly couponId: string; readonly amountMinor: bigint }[];
    readonly at: Date;
  }): Promise<UseRefused | 'already_held' | undefined>;
  /** Marks the order's redemption given back; false when there was none or it was already given back. */
  releaseCoupon(orderId: string, at: Date): Promise<boolean>;
  /** Unmarks a redemption that was given back, past the discount's limit if it must. */
  retakeCoupon(orderId: string): Promise<void>;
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

/** A cart that was left with a way to reach its shopper (spec 18.6, ABN). */
export interface AbandonedCart {
  readonly id: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly abandonedAt: Date;
  readonly updatedAt: Date;
  readonly recoveryToken: string;
  readonly recoveredAt: Date | null;
  /** The order that came of the recovered cart, once there is one. */
  readonly recoveredOrderId: string | null;
  readonly lines: readonly AbandonedLine[];
}

export interface AbandonedLine {
  readonly variantId: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly quantity: number;
  /** The price now, the add-ons chosen included; the cart keeps none. */
  readonly unitPriceMinor: bigint;
  /** What tells this line from another of the same variant: its add-ons and note (spec 18.5). */
  readonly lineKey: string;
  readonly addonOptionIds: readonly string[];
  readonly note: string;
}

export interface AbandonedSummary {
  readonly abandoned: number;
  readonly recovered: number;
  readonly recoveredOrders: number;
}

/** Abandoned carts: the contact a shopper left, the marking, the merchant's list and the recovery. */
export interface AbandonedData {
  /** Keeps the contact on the cart; each part given replaces the one before. */
  saveContact(cartId: string, contact: { readonly phone: string | undefined; readonly email: string | undefined }, at: Date): Promise<void>;
  /**
   * Marks up to `limit` carts that have a contact and lines, and were last touched before `before`, as abandoned, giving each a recovery token
   * (`newToken`). Carts another run holds are skipped, not waited for. How many were marked.
   */
  markAbandoned(before: Date, limit: number, newToken: () => string, at: Date): Promise<number>;
  listAbandoned(after: string | undefined, limit: number): Promise<readonly AbandonedCart[]>;
  abandonedSummary(): Promise<AbandonedSummary>;
  /** The abandoned cart with this recovery token, with its lines. */
  cartByRecovery(token: string): Promise<AbandonedCart | undefined>;
  /** Notes that the cart `fromCartId` was brought back into `intoCartId`. */
  markRecovered(fromCartId: string, intoCartId: string, at: Date): Promise<void>;
  /** The order made from a cart that was brought back is counted against the cart it came from; once. */
  markRecoveredOrder(intoCartId: string, orderId: string): Promise<void>;
}

export interface CheckoutTx extends HoldData, CartData, MerchantData, AbandonedData, ShippingMerchantData {}

/** How the module's data is reached when no order's transaction is open. */
export interface CheckoutRepository {
  inStore<T>(storeId: string, fn: (tx: CheckoutTx) => Promise<T>): Promise<T>;
  /** The stores that have a cart idle since before `before` (read with the platform role: the sweeper's list). */
  storesWithIdleCarts(before: Date): Promise<readonly string[]>;
  /** The stores that have a cart with a contact, not yet marked, last touched before `before` (read with the platform role: the detection's list). */
  storesWithAbandonableCarts(before: Date): Promise<readonly string[]>;
}

/** Binds the data methods to a transaction somebody else opened (the order's); `Scope` is that transaction as the driver calls it. */
export type HoldDataFactory<Scope> = (scope: Scope, storeId: string) => HoldData;

/** The store host's directory: the store a subdomain names, and its status. */
export interface StoreDirectory {
  resolve(subdomain: string): Promise<{ readonly id: string; readonly status: string } | undefined>;
}
