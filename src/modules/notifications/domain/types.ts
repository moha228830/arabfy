// The words of the notifications module (spec 14): what is mailed, what the panel shows, and the
// facts a notification is made from. Nothing here knows Postgres or a mail service.
import type { OrderStatus } from '../../orders/index.ts';

export type Locale = 'ar' | 'en';

export const MAIL_KINDS = ['new_order', 'reminder_1h', 'reminder_12h', 'order_confirmed', 'order_updated', 'plan_allowance', 'webhook_disabled'] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

export type MailRecipient = 'merchant' | 'shopper';

export const PANEL_KINDS = ['new_order', 'build_result', 'low_stock', 'overdue_order', 'plan_allowance', 'webhook_disabled'] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];

/** What a template needs. Never a name, a phone or an address: a mail row is read by many tools. */
export interface MailParams {
  readonly number?: number;
  readonly total?: string;
  readonly status?: string;
  readonly storeName?: string;
  /** plan_allowance: 80 or 100 (percent of the monthly order allowance), the orders counted and the allowance. */
  readonly threshold?: number;
  readonly used?: number;
  readonly allowance?: number;
  /** webhook_disabled: the failed attempts in a row. */
  readonly failures?: number;
}

/** What a panel notice needs, as plain values. The sentence is made when it is listed. */
export interface PanelParams {
  readonly number?: number;
  readonly outcome?: string;
  readonly jobKind?: string;
  readonly available?: number;
  readonly threshold?: number;
  /** plan_allowance: the percentage reached, the orders counted and the allowance. */
  readonly used?: number;
  readonly allowance?: number;
  /** webhook_disabled: the failed attempts in a row. */
  readonly failures?: number;
}

/** What an order mail says about the order, read from the orders module when the mail is made. */
export interface OrderFacts {
  readonly id: string;
  readonly number: number;
  readonly status: OrderStatus;
  readonly currency: string;
  readonly totalMinor: string;
  /** What the shopper typed at checkout; empty when nothing. */
  readonly email: string;
  readonly language: Locale;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface Merchant {
  readonly email: string;
  readonly locale: Locale;
  readonly storeName: string;
}
