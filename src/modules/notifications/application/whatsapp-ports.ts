// The channel seam of the notifications module (spec 18.16): messages about an order on a second channel beside mail. The
// module owns the queue and the worker; who sends is behind `SenderDirectory`, so it knows nothing of the provider.
// `Scope` is the open transaction of one store: a use case only hands it on, and cannot reach the database through it.
import type { FulfilmentStatus, OrderStatus } from '../../orders/index.ts';
import type { Locale } from '../domain/types.ts';

export const MESSAGE_KINDS = ['order_received', 'order_shipped', 'order_delivered', 'cod_confirm'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** A template the merchant has approved with the provider, and the app lists (name, text, parameters). */
export interface WhatsappTemplate {
  readonly kind: MessageKind;
  readonly name: string;
  readonly params: readonly MessageParam[];
  readonly buttons: readonly { readonly payload: string; readonly text: { readonly ar: string; readonly en: string } }[];
  readonly text: { readonly ar: string; readonly en: string };
}

export type MessageParam = 'storeName' | 'number' | 'total' | 'trackingUrl' | 'reviewUrl';

export interface OutgoingMessage {
  /** `+<country><number>`, read from the order at the moment of sending and kept nowhere. */
  readonly to: string;
  readonly kind: MessageKind;
  readonly locale: Locale;
  readonly params: Readonly<Partial<Record<MessageParam, string>>>;
}

export type SendResult = { readonly ok: true; readonly messageId: string } | { readonly ok: false; readonly permanent: boolean; readonly code: string };

export interface MessageSender {
  send(message: OutgoingMessage): Promise<SendResult>;
}

export interface SenderDirectory {
  /** The sender of a store, or undefined when the store has no messaging app enabled. */
  senderFor(storeId: string): Promise<MessageSender | undefined>;
}

export interface QueuedMessage {
  readonly id: string;
  readonly orderId: string;
  readonly kind: MessageKind;
  readonly locale: Locale;
  readonly attempts: number;
}

export interface MessageOrder {
  readonly phone: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly fulfilmentStatus: FulfilmentStatus;
  readonly total: string;
  readonly trackingToken: string;
  readonly storeName: string;
  readonly subdomain: string;
  readonly language: Locale;
}

export interface StoreRunner<Scope> {
  /** Runs `fn` in a transaction of the store, joining the one already open for it. */
  withStore<T>(storeId: string, fn: (scope: Scope) => Promise<T>): Promise<T>;
}

export interface MessageStore<Scope> {
  /** False when the key was already there. */
  enqueue(scope: Scope, message: { readonly id: string; readonly key: string; readonly orderId: string; readonly kind: MessageKind; readonly locale: Locale; readonly at: Date }): Promise<boolean>;
  /** Whether the store has a messaging app enabled (its use decides whether anything is queued at all). */
  channelOn(scope: Scope): Promise<boolean>;
  order(scope: Scope, orderId: string): Promise<MessageOrder | undefined>;
  storesDue(now: Date): Promise<string[]>;
  claimDue(scope: Scope, now: Date, limit: number, holdUntil: Date): Promise<QueuedMessage[]>;
  sentSince(scope: Scope, since: Date): Promise<number>;
  markSent(scope: Scope, id: string, messageId: string, at: Date): Promise<void>;
  markSkipped(scope: Scope, id: string): Promise<void>;
  markFailed(scope: Scope, id: string, failure: { readonly attempts: number; readonly next: Date; readonly dead: boolean; readonly code: string }): Promise<void>;
  byMessageId(scope: Scope, messageId: string): Promise<{ readonly orderId: string; readonly kind: MessageKind } | undefined>;
  /** Writes what the provider said; a later word never moves it backwards. */
  setDelivery(scope: Scope, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void>;
}

/** Told how a queued message ended, in the transaction that records it. */
export type MessageOutcome<Scope> = (scope: Scope, outcome: { readonly orderId: string; readonly kind: MessageKind; readonly result: 'sent' | 'dead' | 'skipped' }) => Promise<void>;
