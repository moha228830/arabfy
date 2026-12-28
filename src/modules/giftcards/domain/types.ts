export type CardStatus = 'active' | 'disabled';

export interface CardView {
  readonly id: string;
  readonly last4: string;
  readonly initialMinor: string;
  readonly balanceMinor: string;
  readonly currency: string;
  readonly status: CardStatus;
  readonly expiresAt: Date | null;
  readonly note: string;
  readonly customerId: string | null;
  readonly customerName: string;
  /** The order that bought it, when a shopper did. */
  readonly orderId: string | null;
  readonly createdAt: Date;
}

export interface CardEntry {
  readonly kind: 'issue' | 'redeem' | 'release' | 'refund';
  readonly amountMinor: string;
  readonly orderId: string | null;
  readonly orderNumber: number | null;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly at: Date;
}

export interface CardDetail extends CardView {
  readonly entries: readonly CardEntry[];
}

export interface GiftProduct {
  readonly productId: string;
  readonly titleAr: string;
  readonly titleEn: string;
}

/** What an order has to do with gift cards, as the order page shows it. */
export interface OrderGiftCards {
  readonly paid: readonly { readonly cardId: string; readonly last4: string; readonly amountMinor: string; readonly returnedMinor: string }[];
  readonly bought: readonly { readonly cardId: string; readonly last4: string; readonly initialMinor: string; readonly balanceMinor: string; readonly status: CardStatus }[];
}
