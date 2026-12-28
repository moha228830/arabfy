// The marketing calls of the panel (spec 18.14): gift cards, loyalty and affiliates.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Card = z.object({ id: z.string(), last4: z.string(), initialMinor: z.string(), balanceMinor: z.string(), currency: z.string(), status: z.enum(['active', 'disabled']), expiresAt: z.string().nullable(), note: z.string(), customerId: z.string().nullable(), customerName: z.string(), orderId: z.string().nullable(), createdAt: z.string() });
export type GiftCard = z.infer<typeof Card>;
const CardDetail = Card.extend({ entries: z.array(z.object({ kind: z.string(), amountMinor: z.string(), orderId: z.string().nullable(), orderNumber: z.number().nullable(), at: z.string() })) });
export type GiftCardDetail = z.infer<typeof CardDetail>;
const Issued = z.object({ card: CardDetail, code: z.string() });
const GiftProduct = z.object({ productId: z.string(), titleAr: z.string(), titleEn: z.string() });
export type GiftProduct = z.infer<typeof GiftProduct>;
const OrderCards = z.object({
  paid: z.array(z.object({ cardId: z.string(), last4: z.string(), amountMinor: z.string(), returnedMinor: z.string() })),
  bought: z.array(z.object({ cardId: z.string(), last4: z.string(), initialMinor: z.string(), balanceMinor: z.string(), status: z.enum(['active', 'disabled']) })),
});
export type OrderGiftCards = z.infer<typeof OrderCards>;

const LoyaltySettings = z.object({ enabled: z.boolean(), earnRate: z.string(), pointValueMinor: z.string(), minRedeemPoints: z.string(), maxSharePercent: z.number(), expiryMonths: z.number().nullable(), welcomePoints: z.string(), returnWindowDays: z.number() });
export type LoyaltySettings = z.infer<typeof LoyaltySettings>;
const Points = z.object({
  customerId: z.string(),
  available: z.string(),
  pending: z.string(),
  entries: z.array(z.object({ kind: z.string(), bucket: z.string(), points: z.string(), orderId: z.string().nullable(), orderNumber: z.number().nullable(), reason: z.string(), at: z.string(), expiresAt: z.string().nullable() })),
});
export type CustomerPoints = z.infer<typeof Points>;
const Top = z.object({ balances: z.array(z.object({ customerId: z.string(), name: z.string(), phone: z.string(), available: z.string(), pending: z.string() })) });
export type TopBalances = z.infer<typeof Top>['balances'];

const totals = { pendingMinor: z.string(), payableMinor: z.string(), paidMinor: z.string() };
const affiliate = { id: z.string(), name: z.string(), phone: z.string(), email: z.string(), code: z.string(), ratePercent: z.string(), enabled: z.boolean(), hasPage: z.boolean() };
const AffiliateList = z.object({ storeUrl: z.string(), affiliates: z.array(z.object({ ...affiliate, ...totals, orders: z.number(), clicks: z.number() })) });
export type AffiliateList = z.infer<typeof AffiliateList>;
export type Affiliate = AffiliateList['affiliates'][number];
const Statement = z.object({
  ...totals,
  affiliate: z.object(affiliate),
  currency: z.string(),
  lines: z.array(z.object({ orderId: z.string(), orderNumber: z.number(), placedAt: z.string(), amountMinor: z.string(), commissionMinor: z.string(), dueMinor: z.string(), status: z.string(), selfReferral: z.boolean() })),
  payouts: z.array(z.object({ id: z.string(), reference: z.string(), paidOn: z.string(), amountMinor: z.string() })),
});
export type Statement = z.infer<typeof Statement>;
const AffiliateSettings = z.object({ cookieDays: z.number(), returnWindowDays: z.number() });
export type AffiliateSettings = z.infer<typeof AffiliateSettings>;

export interface AffiliateBody {
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly code: string;
  readonly ratePercent: string;
  readonly enabled: boolean;
}

const e = encodeURIComponent;
const base = (storeId: string): string => `/v1/stores/${e(storeId)}/marketing`;
const nothing = z.unknown();

export function createMarketingApi(http: Http) {
  return {
    giftCards: {
      list: (storeId: string) => http.json('GET', `${base(storeId)}/gift-cards`, { schema: z.object({ cards: z.array(Card) }) }),
      get: (storeId: string, cardId: string) => http.json('GET', `${base(storeId)}/gift-cards/${e(cardId)}`, { schema: CardDetail }),
      issue: (storeId: string, body: { readonly valueMinor: string; readonly expiresOn?: string; readonly note?: string; readonly customerId?: string }) => http.json('POST', `${base(storeId)}/gift-cards`, { body, schema: Issued }),
      disable: (storeId: string, cardId: string) => http.json('POST', `${base(storeId)}/gift-cards/${e(cardId)}/disable`, { body: {}, schema: CardDetail }),
      products: (storeId: string) => http.json('GET', `${base(storeId)}/gift-card-products`, { schema: z.object({ products: z.array(GiftProduct) }) }),
      mark: (storeId: string, productId: string) => http.empty('PUT', `${base(storeId)}/gift-card-products/${e(productId)}`, { body: {} }),
      unmark: (storeId: string, productId: string) => http.empty('DELETE', `${base(storeId)}/gift-card-products/${e(productId)}`),
      ofOrder: (storeId: string, orderId: string) => http.json('GET', `${base(storeId)}/orders/${e(orderId)}/gift-cards`, { schema: OrderCards }),
    },
    loyalty: {
      settings: (storeId: string) => http.json('GET', `${base(storeId)}/loyalty`, { schema: LoyaltySettings }),
      save: (storeId: string, body: LoyaltySettings) => http.json('PUT', `${base(storeId)}/loyalty`, { body, schema: LoyaltySettings }),
      top: (storeId: string) => http.json('GET', `${base(storeId)}/loyalty/top`, { schema: Top }),
      customer: (storeId: string, customerId: string) => http.json('GET', `${base(storeId)}/loyalty/customers/${e(customerId)}`, { schema: Points }),
      adjust: (storeId: string, customerId: string, body: { readonly points: string; readonly reason: string }) => http.json('POST', `${base(storeId)}/loyalty/customers/${e(customerId)}/adjustments`, { body, schema: Points }),
    },
    affiliates: {
      list: (storeId: string) => http.json('GET', `${base(storeId)}/affiliates`, { schema: AffiliateList }),
      create: (storeId: string, body: AffiliateBody) => http.json('POST', `${base(storeId)}/affiliates`, { body, schema: nothing }),
      update: (storeId: string, id: string, body: AffiliateBody) => http.json('PUT', `${base(storeId)}/affiliates/${e(id)}`, { body, schema: nothing }),
      remove: (storeId: string, id: string) => http.empty('DELETE', `${base(storeId)}/affiliates/${e(id)}`),
      statement: (storeId: string, id: string) => http.json('GET', `${base(storeId)}/affiliates/${e(id)}/statement`, { schema: Statement }),
      pay: (storeId: string, id: string, body: { readonly reference: string; readonly paidOn: string }) => http.json('POST', `${base(storeId)}/affiliates/${e(id)}/payouts`, { body, schema: Statement }),
      link: (storeId: string, id: string) => http.json('POST', `${base(storeId)}/affiliates/${e(id)}/link`, { body: {}, schema: z.object({ url: z.string() }) }),
      revokeLink: (storeId: string, id: string) => http.empty('DELETE', `${base(storeId)}/affiliates/${e(id)}/link`),
      settings: (storeId: string) => http.json('GET', `${base(storeId)}/affiliate-settings`, { schema: AffiliateSettings }),
      saveSettings: (storeId: string, body: AffiliateSettings) => http.json('PUT', `${base(storeId)}/affiliate-settings`, { body, schema: AffiliateSettings }),
    },
  };
}
