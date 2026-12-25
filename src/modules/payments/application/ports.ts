// What the payments use cases need from storage, on ONE transaction: the holds, and everything orders does in its own
// transaction. The Postgres side is in infra/ and is built in the composition root.
import type { OnlineTransaction, WorkContext } from '../../orders/index.ts';
import type { Hold, HoldStatus } from '../domain/holds.ts';
import type { OrderSnapshot, PaymentMethod } from '../../orders/index.ts';

export interface NewHold {
  readonly orderId: string;
  readonly method: PaymentMethod;
  readonly amountMinor: bigint;
  readonly currency: string;
  readonly snapshot: OrderSnapshot;
  readonly startKey: string;
  readonly requestHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

export interface AuditLine {
  readonly action: string;
  readonly entityId: string;
  readonly details: Readonly<Record<string, string | number | boolean>>;
}

/** The hold rows. */
export interface HoldStore {
  /** Takes the turn of one submit of a form, so a double click and its twin run one after the other. */
  lockStartKey(startKey: string): Promise<void>;
  holdByStartKey(startKey: string): Promise<Hold | undefined>;
  insertHold(hold: NewHold): Promise<void>;
  /** The hold with its row locked until the transaction ends: a notification and the sweeper take turns here. */
  lockHold(orderId: string): Promise<Hold | undefined>;
  /** Writes the provider's reference, once. */
  saveProviderRef(orderId: string, providerRef: string): Promise<void>;
  /** Moves a hold forward; the database refuses any other move. */
  settleHold(orderId: string, status: HoldStatus, reason: string, at: Date): Promise<void>;
  /** How many holds this phone and this address have waiting for money. */
  awaitingFor(who: { readonly phone: string; readonly ip: string }): Promise<{ readonly byPhone: number; readonly byIp: number }>;
  /** A line in the store's activity log for something that has no order to carry it. */
  audit(line: AuditLine, at: Date): Promise<void>;
}

export type PaymentsTransaction = HoldStore & OnlineTransaction;

export interface PaymentsRepository {
  inStore<T>(storeId: string, context: WorkContext, fn: (tx: PaymentsTransaction) => Promise<T>): Promise<T>;
  /** The holds whose time is up, across stores (the sweeper's view; it can read nothing else). */
  dueHolds(now: Date, limit: number): Promise<readonly { readonly storeId: string; readonly orderId: string }[]>;
}
