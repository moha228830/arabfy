// What the use cases need from storage. The Postgres implementation is in infra/ and is
// built in the composition root; the use cases see only this. Every method runs inside
// the one transaction `inStore` opened for one store.
import type { NewEvent } from '../../../kernel/events/envelope.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { FulfilmentStatus, OrderAction, OrderStatus, PaymentStatus } from '../domain/machines.ts';
import type {
  AddressInput,
  BlockedPhone,
  Channel,
  CollectionList,
  HistoryEntry,
  Language,
  OrderFilter,
  OrderRows,
  OrderSettings,
  OrderView,
  PaymentMethod,
  PlacedOrder,
  ReturnOutcome,
  TrackingView,
  Who,
} from '../domain/types.ts';
import type { HoldPort, Quote } from './checkout.ts';
import type { OrderRefunds, PaymentLedger } from './ledger-ports.ts';
import type { ReturnStore } from './return-ports.ts';
import type { SettlementStore } from './settlement-ports.ts';
import type { ShipmentStore } from './shipment-ports.ts';

/** What the transaction stamps on every change it makes: who, when, and (for a move) what and why. */
export interface WorkContext {
  readonly who: Who;
  readonly at: Date;
}

export type KeyClaim =
  | { readonly kind: 'fresh' }
  | { readonly kind: 'replay'; readonly response: PlacedOrder }
  | { readonly kind: 'mismatch' };

export interface NewOrder {
  readonly id: string;
  readonly number: number;
  readonly channel: Channel;
  readonly paymentMethod: PaymentMethod;
  readonly quote: Quote;
  /** The method's name as it is today, kept with the order. */
  readonly paymentMethodName: { readonly ar: string; readonly en: string };
  readonly phone: string;
  readonly name: string;
  readonly email: string;
  readonly language: Language;
  readonly address: AddressInput;
  readonly ip: string;
  readonly trackingToken: string;
  readonly confirmDeadline: Date;
  readonly lineIds: readonly string[];
}

/** One move of the three machines, written as the table says it ends (the database checks it again). */
export interface OrderMove {
  readonly orderId: string;
  /** Who made the move: the history keeps it. */
  readonly who: Who;
  readonly action: OrderAction | 'sync';
  /** The button behind a sync, for the history (a sync is caused by a shipment's move). */
  readonly label?: string | undefined;
  readonly reason: string;
  readonly status: OrderStatus;
  readonly fulfilment: FulfilmentStatus;
  readonly payment: PaymentStatus;
  readonly attempts: number;
  /** Set when the move refunds: the amount is the order's total. */
  readonly refundedAt: Date | null;
  readonly restocked: boolean;
  readonly courier: { readonly name: string; readonly trackingNumber: string } | null;
}

/** The outcome row of a return (ORD-28), written with the move that returns the order. */
export interface NewReturn {
  readonly id: string;
  readonly orderId: string;
  readonly kind: ReturnOutcome['kind'];
  readonly restocked: boolean;
  readonly refundMinor: string;
  readonly reason: string;
}

export interface TrackingLookup {
  readonly kind: 'found' | 'miss' | 'limited';
  readonly view?: TrackingView;
}

/** The store's currency and the merchant's order settings. */
export interface OrderSettingsPort {
  currency(): Promise<CurrencyCode>;
  settings(): Promise<OrderSettings>;
  saveSettings(patch: Partial<OrderSettings>): Promise<OrderSettings>;
}

/** What placing an order checks before it takes anything: its idempotency key, the abuse caps, the block list. */
export interface PlacementGuards {
  claimKey(input: { session: string; key: string; hash: string; expiresAt: Date }): Promise<KeyClaim>;
  finishKey(session: string, key: string, orderId: string, response: PlacedOrder): Promise<void>;
  /** Takes the turns of the shopper's number and address, so two orders at once cannot both pass a cap. */
  lockShopper(phone: string, ip: string): Promise<void>;
  pendingFor(phone: string): Promise<number>;
  /** When the orders of this address were placed since `since`, oldest first; with a number, only that number's (a device). */
  placedTimes(ip: string, phone: string | undefined, since: Date): Promise<readonly Date[]>;
  isBlocked(phone: string): Promise<boolean>;
  phoneReturns(phone: string): Promise<number>;
}

/** The stock an order takes and gives back. */
export interface StockPort {
  reserve(input: { orderId: string; variantIds: readonly string[]; quantities: readonly number[] }): Promise<void>;
  release(orderId: string, who: Who): Promise<void>;
}

/** The order itself: its number, its row (locked for a move), the move, and how a return ended. */
export interface OrderStore {
  nextNumber(): Promise<number>;
  insertOrder(order: NewOrder): Promise<void>;
  /** The order, its row locked until this transaction ends: confirm and expire take turns here. */
  lockOrder(orderId: string): Promise<OrderView | undefined>;
  order(orderId: string): Promise<OrderView | undefined>;
  moveOrder(move: OrderMove): Promise<void>;
  /** Writes how a return ended, in the transaction of the move that returned the order. */
  recordReturn(input: NewReturn): Promise<void>;
}

/** What the merchant reads about orders. */
export interface OrderReads {
  orders(filter: OrderFilter): Promise<OrderRows>;
  history(orderId: string): Promise<readonly HistoryEntry[]>;
  collectionList(): Promise<CollectionList>;
}

/** The merchant's block list. */
export interface BlockList {
  blocked(): Promise<readonly BlockedPhone[]>;
  block(input: { id: string; phone: string; reason: string }): Promise<BlockedPhone>;
  unblock(id: string): Promise<boolean>;
}

/** What concerns the shopper's own data: the tracking lookup and the erasure. */
export interface ShopperPrivacy {
  /** Replaces the shopper's details in every order of this number, and records that it was done; answers how many orders. */
  eraseShopper(input: { phone: string; auditId: string; who: Who }): Promise<number>;
  /** Looks an order up for the tracking page. A miss is recorded, and too many misses from one source are `limited`. */
  track(input: { token: string } | { number: number; phone: string }, ip: string, limit: { readonly misses: number; readonly windowMs: number }): Promise<TrackingLookup>;
}

/** Writes an event on this transaction: it commits or rolls back with the change it announces. */
export interface EventSink {
  announce(event: NewEvent): Promise<void>;
}

/** What a move of the order's machines needs: the order, the stock, the coupon, the events and the ledger. */
export type MoveTransaction = OrderStore & StockPort & HoldPort & EventSink & PaymentLedger & ShipmentStore & OrderRefunds & ReturnStore;

/** Everything a use case may ask inside the one transaction `inStore` opens; each use case names the part it uses. */
export type OrdersTransaction = OrderSettingsPort &
  PlacementGuards &
  StockPort &
  HoldPort &
  OrderStore &
  OrderReads &
  BlockList &
  ShopperPrivacy &
  EventSink &
  PaymentLedger &
  OrderRefunds &
  ShipmentStore &
  SettlementStore &
  ReturnStore;

export interface OrdersRepository {
  inStore<T>(storeId: string, context: WorkContext, fn: (tx: OrdersTransaction) => Promise<T>): Promise<T>;
  /** The orders waiting for confirmation whose time is up, across stores (the worker's view; it can read nothing else). */
  dueOrders(now: Date, limit: number): Promise<readonly { readonly storeId: string; readonly orderId: string }[]>;
  /**
   * The open parcels the tracking sweep should ask a carrier about, across stores (the worker's view): parcels of the carriers named
   * (those that send no notifications), and parcels whose waybill is still pending, that were not asked about in the last `everyMs`,
   * at most `perStore` for each store and `limit` in all, oldest asked first. A parcel past `maxAgeMs` from its waybill is not listed.
   */
  dueCarrierPolls(input: CarrierPollQuery): Promise<readonly DueCarrierPoll[]>;
}

export interface CarrierPollQuery {
  readonly apps: readonly string[];
  readonly now: Date;
  readonly everyMs: number;
  readonly maxAgeMs: number;
  readonly perStore: number;
  readonly limit: number;
}

export interface DueCarrierPoll {
  readonly storeId: string;
  readonly shipmentId: string;
  readonly carrierApp: string;
  readonly waybill: string;
  /** The waybill has no tracking number yet (a carrier that makes it after answering). */
  readonly pending: boolean;
}
