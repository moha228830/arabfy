// What the offers module asks of the database (spec 18.15), and of the other modules that hold what an order is made of.
import type { PaymentStatus } from '../../orders/index.ts';
import type { HoldData } from '../../checkout/index.ts';
import type { OfferDraft, OfferStatus, Trigger, Version, VersionCode } from '../domain/offer.ts';

export interface Offer extends OfferDraft {
  readonly id: string;
  readonly status: OfferStatus;
}

export interface VersionStats {
  readonly code: VersionCode;
  readonly shown: number;
  readonly accepted: number;
  readonly revenueMinor: string;
}

/** The reads that price a line: the checkout's own, on this transaction. */
export type LinePricing = Pick<HoldData, 'variants' | 'addonGroups' | 'lineQuantityCap' | 'taxFacts'>;

export interface OfferOrder {
  readonly id: string;
  readonly number: number;
  readonly createdAt: Date;
  readonly status: string;
  readonly paymentMethod: string;
  readonly paymentStatus: PaymentStatus;
  readonly fulfilmentStatus: string;
  /** A gift card or loyalty points paid part of it (spec 18.14): no line may be added to it. */
  readonly paidWithRewards: boolean;
  readonly currency: string;
  readonly language: 'ar' | 'en';
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly address: { readonly city: string; readonly line1: string; readonly line2: string; readonly notes: string };
  readonly zone: { readonly id: string; readonly nameAr: string; readonly nameEn: string } | undefined;
  /** The tax terms and the seller the order was made with; undefined for a store that was not registered. */
  readonly tax: { readonly rate: string; readonly inclusive: boolean; readonly country: string; readonly taxNumber: string; readonly sellerNameAr: string; readonly sellerNameEn: string; readonly sellerAddressAr: string; readonly sellerAddressEn: string } | undefined;
  readonly variantIds: ReadonlySet<string>;
  readonly productIds: ReadonlySet<string>;
  readonly categoryIds: ReadonlySet<string>;
}

export interface OfferView {
  readonly offerId: string;
  readonly version: VersionCode;
  readonly acceptedKind: 'same_order' | 'linked' | null;
  readonly acceptedOrderId: string | null;
}

export interface AddedLine {
  readonly lineId: string;
  readonly variantId: string;
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceMinor: bigint;
  readonly lineTotalMinor: bigint;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly discountMinor: bigint;
  readonly discountShareMinor: bigint;
  readonly taxableMinor: bigint;
  readonly taxMinor: bigint;
  readonly taxExempt: boolean;
  /** What exclusive prices add to the total; zero otherwise. */
  readonly taxAddedMinor: bigint;
}

export interface MerchantOffersTx {
  list(): Promise<readonly Offer[]>;
  find(id: string): Promise<Offer | undefined>;
  insert(offer: Offer, at: Date): Promise<void>;
  replace(offer: Offer, at: Date): Promise<void>;
  /** False when another live offer holds the same trigger. */
  setStatus(id: string, status: OfferStatus, at: Date): Promise<boolean>;
  remove(id: string): Promise<void>;
  stats(id: string): Promise<readonly VersionStats[]>;
  /** Whether what a trigger or a version names is this store's. */
  triggerExists(trigger: Trigger): Promise<boolean>;
  versionExists(version: Version): Promise<boolean>;
}

export interface ShopperOffersTx extends LinePricing {
  /** The order of a tracking link, locked until the transaction ends when `lock` is set. */
  order(token: string, lock: boolean): Promise<OfferOrder | undefined>;
  view(orderId: string): Promise<OfferView | undefined>;
  liveOffers(): Promise<readonly Offer[]>;
  offer(id: string): Promise<Offer | undefined>;
  recordShown(orderId: string, offerId: string, version: VersionCode, at: Date): Promise<void>;
  markAccepted(orderId: string, kind: 'same_order' | 'linked', acceptedOrderId: string, amountMinor: bigint, at: Date): Promise<void>;
  firstVariant(productId: string): Promise<string | undefined>;
  /** Reserves the line's stock, writes it, moves the order's money, and records it in history, audit and the outbox. */
  addLine(order: OfferOrder, line: AddedLine, at: Date): Promise<void>;
  /** A one-use discount of this percent on the product, for the linked order of a card payment; its code. */
  linkedDiscount(order: OfferOrder, productId: string, percent: number, at: Date): Promise<string>;
}

export interface OfferStore {
  readonly id: string;
  readonly subdomain: string;
}

export interface OffersRepository {
  inStore<T>(storeId: string, fn: (tx: MerchantOffersTx & ShopperOffersTx) => Promise<T>): Promise<T>;
  storeOf(subdomain: string): Promise<OfferStore | undefined>;
}
