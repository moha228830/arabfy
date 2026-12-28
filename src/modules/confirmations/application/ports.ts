// What the confirmation use cases need (spec 18.16). Postgres is in infra/; the orders, the risk score and the message
// channel are given by the composition root. `Scope` is the
// open transaction of one store: a use case only hands it on, and cannot reach the database through it.
import type { OrderStatus } from '../../orders/index.ts';
import type { ConfirmationOutcome, ConfirmationSettings, ConfirmationState } from '../domain/confirmation.ts';

export interface ConfirmationRow {
  readonly orderId: string;
  readonly state: ConfirmationState;
  readonly requests: number;
  readonly createdAt: Date;
  readonly requestedAt: Date | null;
  readonly deliveredAt: Date | null;
  readonly confirmedAt: Date | null;
  readonly declinedAt: Date | null;
  readonly noReplyAt: Date | null;
  readonly outcome: ConfirmationOutcome | null;
}

export interface ConfirmationItem extends ConfirmationRow {
  readonly number: number;
  readonly orderStatus: OrderStatus;
  readonly totalMinor: string;
  readonly currency: string;
}

export interface OrderForConfirmation {
  readonly status: OrderStatus;
  readonly paymentMethod: string;
  readonly language: 'ar' | 'en';
}

export interface ConfirmationsTx<Scope> {
  /** The store's open transaction, for the message channel to queue in. */
  readonly scope: Scope;
  settings(): Promise<ConfirmationSettings>;
  saveSettings(settings: ConfirmationSettings, at: Date): Promise<void>;
  channelOn(): Promise<boolean>;
  /** The id of the store's messaging install: who the order's history names. */
  installId(): Promise<string | undefined>;
  order(orderId: string): Promise<OrderForConfirmation | undefined>;
  add(orderId: string, at: Date): Promise<void>;
  lock(orderId: string): Promise<ConfirmationRow | undefined>;
  get(orderId: string): Promise<ConfirmationRow | undefined>;
  list(query: { readonly state?: ConfirmationState; readonly orderIds?: readonly string[]; readonly limit: number; readonly before?: { readonly at: Date; readonly orderId: string } }): Promise<readonly ConfirmationItem[]>;
  remove(orderId: string): Promise<void>;
  /** A queued row taken for this worker (its next try moves on), or undefined. */
  claim(orderId: string, at: Date, holdUntil: Date): Promise<{ readonly attempts: number } | undefined>;
  /** Hands a queued row to the message queue: the worker does not take it again. */
  handedOver(orderId: string, at: Date): Promise<void>;
  setState(orderId: string, change: { readonly state: ConfirmationState; readonly at: Date; readonly outcome?: ConfirmationOutcome; readonly requests?: number }): Promise<void>;
  setOutcome(orderId: string, outcome: ConfirmationOutcome): Promise<void>;
  /** A resend: queued again for the message queue, the request count raised. */
  reopen(orderId: string, at: Date, requests: number): Promise<void>;
  /** Marks as `no_reply` what was asked before `before` and is still unanswered. Returns how many. */
  expire(before: Date, at: Date): Promise<number>;
  /** When the last message for this order was queued, for the resend limit. */
  lastRequestAt(orderId: string): Promise<Date | undefined>;
}

export interface ConfirmationsRepository<Scope> {
  inStore<T>(storeId: string, fn: (tx: ConfirmationsTx<Scope>) => Promise<T>): Promise<T>;
  /** Stores with a decision waiting or an answer overdue (the worker's view: ids and times). */
  storesWithWork(now: Date): Promise<readonly string[]>;
  queued(storeId: string, now: Date, limit: number): Promise<readonly string[]>;
}

export interface ConfirmationPorts<Scope> {
  /** The cash-on-delivery risk score of an order (CUS-8), or undefined when it has none. */
  riskScore(storeId: string, orderId: string): Promise<number | undefined>;
  /** Takes the existing order action as the actor `app`. `moved` when the order is no longer waiting. */
  act(storeId: string, orderId: string, action: 'confirm' | 'reject', actorId: string, reason: string): Promise<'done' | 'moved'>;
  /** Queues the confirmation message for an order. */
  request(scope: Scope, input: { readonly orderId: string; readonly locale: 'ar' | 'en'; readonly attempt: number }): Promise<void>;
  /** What the message a reply names was about. */
  messageOf(scope: Scope, messageId: string): Promise<{ readonly orderId: string; readonly kind: string } | undefined>;
  delivery(scope: Scope, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void>;
}
