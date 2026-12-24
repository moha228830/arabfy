// What the notifications use cases need from outside (spec 5.2, 14). The mail service is a port: the
// provider is the owner's decision, and the default is a log line. Storage and the facts of other
// modules are ports too; Postgres lives in infra/ and is wired in the composition root.
import type { Tx } from '../../../kernel/db/index.ts';
import type { MailKind, MailParams, MailRecipient, Locale, Merchant, OrderFacts, PanelKind, PanelParams } from '../domain/types.ts';

export interface OutgoingMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly locale: Locale;
  readonly kind: MailKind;
  /** The same for every attempt of one notification: a provider that supports it can drop a repeat. */
  readonly idempotencyKey: string;
}

/** Sends one mail or throws. It is called outside any rule of the order: a failure is retried later. */
export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

export interface NewMail {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly kind: MailKind;
  readonly recipient: MailRecipient;
  readonly entityType: string;
  readonly entityId: string;
  readonly locale: Locale;
  readonly to: string;
  readonly params: MailParams;
  readonly at: Date;
}

export interface NewPanel {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly kind: PanelKind;
  readonly entityType: string;
  readonly entityId: string;
  readonly params: PanelParams;
  readonly at: Date;
}

export interface DueMail {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly kind: MailKind;
  readonly entityType: string;
  readonly entityId: string;
  readonly locale: Locale;
  readonly to: string;
  readonly params: MailParams;
  readonly attempts: number;
  /** The request that caused the mail: the trace id the provider call and its log line carry. */
  readonly traceId: string | undefined;
}

export interface PanelRow {
  readonly id: string;
  readonly kind: PanelKind;
  readonly params: PanelParams;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

export interface PanelQuery {
  readonly kinds: readonly PanelKind[];
  readonly unreadOnly: boolean;
  readonly limit: number;
  readonly before?: { readonly at: Date; readonly id: string };
}

/** Storage. Every method with a `tx` runs in the transaction of one store (withStore). */
export interface NotificationsRepository {
  /** False when the key was already there: the notification exists, nothing was written. */
  addMail(tx: Tx, mail: NewMail): Promise<boolean>;
  addPanel(tx: Tx, notice: NewPanel): Promise<boolean>;
  /** Stores with mail due (the platform sees only that, not who it is for). */
  storesWithMailDue(now: Date): Promise<string[]>;
  /**
   * The oldest due mail, taken for this worker: each is held (not due again) until `holdUntil`, so another worker finds it
   * taken while this one sends outside the transaction. A mail whose outcome is never written is due again after the hold.
   */
  claimDue(tx: Tx, now: Date, limit: number, holdUntil: Date): Promise<DueMail[]>;
  markSent(tx: Tx, id: string, at: Date): Promise<void>;
  markSkipped(tx: Tx, id: string): Promise<void>;
  markFailed(tx: Tx, id: string, failure: { readonly attempts: number; readonly next: Date; readonly dead: boolean; readonly code: string }): Promise<void>;
  /** Stores a worker looks into for reminders: every store that is not closed or deleted. */
  activeStores(): Promise<string[]>;
  listPanel(tx: Tx, query: PanelQuery): Promise<PanelRow[]>;
  unreadCount(tx: Tx, kinds: readonly PanelKind[]): Promise<number>;
  /** Marks these notices read (all unread of the allowed kinds when `ids` is undefined). Returns how many changed. */
  markRead(tx: Tx, input: { readonly ids?: readonly string[]; readonly kinds: readonly PanelKind[]; readonly at: Date }): Promise<number>;
}

/** What this module reads of the others (their tables are theirs): the order, and who the merchant is. */
export interface Sources {
  order(tx: Tx, orderId: string): Promise<OrderFacts | undefined>;
  /** Orders waiting for the merchant to confirm them. */
  pendingOrders(tx: Tx): Promise<OrderFacts[]>;
  /** Confirmed orders not touched since `before`. */
  staleConfirmed(tx: Tx, before: Date): Promise<OrderFacts[]>;
  merchant(tx: Tx): Promise<Merchant | undefined>;
}
