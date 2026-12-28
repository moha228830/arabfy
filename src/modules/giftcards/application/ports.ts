import type { CardDetail, CardView, GiftProduct, OrderGiftCards } from '../domain/types.ts';

export interface Who {
  readonly kind: string;
  readonly id: string;
}

export interface NewCard {
  readonly id: string;
  readonly codeHash: string;
  readonly last4: string;
  readonly codeSealed: string | null;
  readonly initialMinor: bigint;
  readonly currency: string;
  readonly expiresAt: Date | null;
  readonly note: string;
  readonly customerId: string | null;
  readonly orderId: string | null;
  readonly orderLineId: string | null;
  readonly unitIndex: number | null;
  readonly mailDue: boolean;
  readonly at: Date;
}

export interface GiftUnit {
  readonly lineId: string;
  readonly unitIndex: number;
  readonly valueMinor: bigint;
  readonly customerId: string | null;
  readonly email: string;
  readonly currency: string;
}

export interface DueCardMail {
  readonly id: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly to: string;
  readonly locale: 'ar' | 'en';
  readonly storeName: string;
  readonly sealed: string;
  readonly initialMinor: bigint;
  readonly currency: string;
}

export interface GiftCardTx {
  currency(): Promise<string>;
  /** False when the card of that order line and unit is there already: it is made active again if only the order disabled it. */
  insertCard(card: NewCard, who: Who): Promise<boolean>;
  cards(limit: number): Promise<readonly CardView[]>;
  card(id: string): Promise<CardDetail | undefined>;
  disable(id: string, who: Who, at: Date): Promise<boolean>;
  customerExists(id: string): Promise<boolean>;
  products(): Promise<readonly GiftProduct[]>;
  markProduct(productId: string, at: Date): Promise<boolean>;
  unmarkProduct(productId: string): Promise<boolean>;
  orderCards(orderId: string): Promise<OrderGiftCards>;
  /** The gift card units of an order whose money is collected and that has not ended, the order's row locked. */
  boughtUnits(orderId: string): Promise<readonly GiftUnit[]>;
  /** The sealed codes of the active cards an order bought. */
  sealedOfOrder(orderId: string): Promise<readonly { readonly id: string; readonly sealed: string; readonly initialMinor: bigint; readonly currency: string }[]>;
  /** What the order's cards paid and still hold of it. */
  paidByCards(orderId: string): Promise<bigint>;
  dueMails(limit: number): Promise<readonly DueCardMail[]>;
  markMail(id: string, sent: boolean): Promise<void>;
  audit(action: string, entityId: string, who: Who, at: Date): Promise<void>;
}

export interface GiftCardRepository {
  inStore<T>(storeId: string, fn: (tx: GiftCardTx) => Promise<T>): Promise<T>;
  /** The stores that have a card to mail (the worker's view: ids only). */
  storesWithDueMail(): Promise<readonly string[]>;
  /** The store and the order behind a tracking token. */
  orderOfToken(subdomain: string, token: string): Promise<{ readonly storeId: string; readonly orderId: string } | undefined>;
}

/** Seals a code so it can be shown again; the composition root gives the platform's keys. */
export interface CodeVault {
  seal(storeId: string, cardId: string, code: string): string;
  open(storeId: string, cardId: string, sealed: string): string;
}

export interface GiftCardMail {
  send(mail: { readonly to: string; readonly subject: string; readonly text: string; readonly locale: 'ar' | 'en'; readonly key: string }): Promise<void>;
}
