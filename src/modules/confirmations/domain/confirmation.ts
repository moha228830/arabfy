// The words of cash-on-delivery confirmation (spec 18.16).
export const CONFIRMATION_MODES = ['off', 'all', 'risk'] as const;
export type ConfirmationMode = (typeof CONFIRMATION_MODES)[number];

export const CONFIRMATION_STATES = ['queued', 'requested', 'delivered', 'confirmed', 'declined', 'no_reply', 'failed'] as const;
export type ConfirmationState = (typeof CONFIRMATION_STATES)[number];

export type ConfirmationOutcome = 'confirmed_order' | 'rejected_order' | 'marked' | 'order_moved';

export interface ConfirmationSettings {
  readonly mode: ConfirmationMode;
  /** With mode `risk`: ask when the order's score (CUS-8) is at least this. */
  readonly riskThreshold: number;
  readonly autoConfirm: boolean;
  readonly autoCancel: boolean;
  readonly noReplyHours: number;
}

export const DEFAULT_SETTINGS: ConfirmationSettings = { mode: 'off', riskThreshold: 60, autoConfirm: false, autoCancel: false, noReplyHours: 24 };

/** At most this many resends per order, at least this far apart. */
export const MAX_RESENDS = 3;
export const RESEND_GAP_MS = 10 * 60_000;

export const DECLINE_REASON = 'رفض العميل عبر واتساب';
export const CONFIRM_REASON = 'أكّد العميل عبر واتساب';

/** A shopper's answer is taken once: after it, no later press changes the record. */
export const isAnswered = (state: ConfirmationState): boolean => state === 'confirmed' || state === 'declined';
