// What the checkout sessions need of a database (spec 10.2), in the module's own words.
// A session is found by the SHA-256 of its token; the checkout host does not know the store
// before it has looked the session up, so one question is asked with the platform role.
import type { CheckoutTx } from './ports.ts';
import type { Tenders } from './tenders.ts';

/** One line the session keeps: the variant, how many, and the add-ons and note chosen. The price is never kept (spec 10.1). */
export interface SessionLine {
  readonly variantId: string;
  readonly quantity: number;
  readonly addonOptionIds?: readonly string[];
  readonly note?: string;
  /** The most the cart allowed of the line; see RequestedLine.ceiling. */
  readonly ceiling?: number;
}

export interface SessionRecord {
  readonly id: string;
  readonly cartId: string | null;
  /** The idempotency key the page puts in its hidden field. */
  readonly formKey: string;
  readonly lines: readonly SessionLine[];
  readonly expiresAt: Date;
  readonly consumedAt: Date | null;
  /** The idempotency key of the request that made the order. */
  readonly consumedKey: string | null;
}

/** What the pages print about the shop: its name, its currency and what the merchant wrote for a manual payment. */
export interface ShopFacts {
  readonly nameAr: string;
  readonly nameEn: string;
  readonly currency: string | undefined;
  readonly manualInstructionsAr: string;
  readonly manualInstructionsEn: string;
  /** The merchant's WhatsApp number (+ and digits), or '' when none: shown with a refusal the shopper cannot fix by typing again. */
  readonly whatsappNumber: string;
}

export interface SessionData {
  /** Gift cards and points on this transaction (spec 18.14); absent where they are not composed. */
  readonly tenders?: Tenders | undefined;
  /** Removes the cart's sessions that have not made an order: one open session per cart. */
  deleteOpenSessions(cartId: string): Promise<void>;
  insertSession(input: { readonly id: string; readonly cartId: string; readonly tokenHash: string; readonly formKey: string; readonly lines: readonly SessionLine[]; readonly at: Date; readonly expiresAt: Date }): Promise<void>;
  /** The session with this token hash, its row locked until the transaction ends: two submits of one session take turns. */
  lockSession(tokenHash: string): Promise<SessionRecord | undefined>;
  consumeSession(id: string, key: string, at: Date): Promise<void>;
  /** The customer of the order said yes to marketing mail on the checkout page (spec 18.15). */
  recordMarketingConsent(orderId: string, at: Date): Promise<void>;
  /** The cart's lines are gone once its order is made. */
  clearCart(cartId: string): Promise<void>;
  /** Names the cart of the order made next in this transaction, for the visit session it takes (spec 18.11); null names none. */
  attributeOrder(cartId: string | null): Promise<void>;
  deleteExpiredSessions(before: Date): Promise<number>;
  shopFacts(): Promise<ShopFacts>;
  /** The owner paused the store: no checkout starts and no order is placed until it resumes. */
  storePaused(): Promise<boolean>;
  /** The text of the published theme's `config/settings_data.json`, when it has one. */
  themeSettings(): Promise<string | undefined>;
}

export type SessionTx = CheckoutTx & SessionData;

export interface SessionStore {
  readonly storeId: string;
  readonly subdomain: string;
  readonly status: string;
}

export interface SessionRepository {
  /** The store whose session has this token hash, with its subdomain and status, read with the platform role. */
  storeOfSession(tokenHash: string): Promise<SessionStore | undefined>;
  inStore<T>(storeId: string, fn: (tx: SessionTx) => Promise<T>): Promise<T>;
  /** The stores that hold sessions that ended before `before` (the sweeper's list). */
  storesWithExpiredSessions(before: Date): Promise<readonly string[]>;
}
