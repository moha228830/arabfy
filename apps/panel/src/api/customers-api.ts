// The customers, segments and abandoned-carts calls of the panel (spec 18.6): what the routes under
// /v1/stores/:storeId/{customers,segments,abandoned-carts} and an order's customer card answer with. Money is
// text of minor units; dates are ISO text; a risk reason is a code the panel puts into plain words.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const CONSENT = z.enum(['unknown', 'yes', 'no']);
export type Consent = z.infer<typeof CONSENT>;

export const CustomerSummary = z.object({
  id: z.string(),
  phone: z.string(),
  name: z.string(),
  email: z.string(),
  tags: z.array(z.string()),
  marketingConsent: CONSENT,
  ordersCount: z.number(),
  spentMinor: z.string(),
  lastOrderAt: z.string().nullable(),
  erased: z.boolean(),
  createdAt: z.string(),
});
export type CustomerSummary = z.infer<typeof CustomerSummary>;

export const CustomerDetail = CustomerSummary.extend({
  notes: z.string(),
  language: z.string(),
  consentAt: z.string().nullable(),
  consentSource: z.string().nullable(),
  addresses: z.array(z.object({ id: z.string(), city: z.string(), line1: z.string(), line2: z.string(), notes: z.string(), lastUsedAt: z.string() })),
  orders: z.array(z.object({ id: z.string(), number: z.number(), status: z.string(), paymentMethod: z.string(), totalMinor: z.string(), currency: z.string(), createdAt: z.string() })),
  segments: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type CustomerDetail = z.infer<typeof CustomerDetail>;

export const CustomerPage = z.object({ items: z.array(CustomerSummary), next: z.string().optional() });

export const SegmentRules = z.object({
  ordersMin: z.number().optional(),
  ordersMax: z.number().optional(),
  spentMinMinor: z.string().optional(),
  spentMaxMinor: z.string().optional(),
  lastOrderBefore: z.string().optional(),
  lastOrderAfter: z.string().optional(),
  tag: z.string().optional(),
  city: z.string().optional(),
});
export type SegmentRules = z.infer<typeof SegmentRules>;

export const Segment = z.object({ id: z.string(), name: z.string(), rules: SegmentRules, members: z.number(), createdAt: z.string() });
export type Segment = z.infer<typeof Segment>;

export const RISK_LEVELS = ['neutral', 'low', 'medium', 'high'] as const;
const Risk = z.object({
  score: z.number(),
  level: z.string(),
  reasons: z.array(z.object({ code: z.string(), count: z.number(), points: z.number() })),
});
export type Risk = z.infer<typeof Risk>;

export const OrderCustomer = z.object({ customer: CustomerSummary.nullable(), risk: Risk.nullable() });
export type OrderCustomer = z.infer<typeof OrderCustomer>;

export const AbandonedCart = z.object({
  id: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  abandonedAt: z.string(),
  recoveryPath: z.string(),
  currency: z.string(),
  valueMinor: z.string(),
  lines: z.array(z.object({ variantId: z.string(), titleAr: z.string(), titleEn: z.string(), variantTitleAr: z.string(), variantTitleEn: z.string(), quantity: z.number(), unitPriceMinor: z.string() })),
  recoveredAt: z.string().nullable(),
  recoveredOrderId: z.string().nullable(),
});
export type AbandonedCart = z.infer<typeof AbandonedCart>;

export const AbandonedList = z.object({
  items: z.array(AbandonedCart),
  next: z.string().optional(),
  summary: z.object({ abandoned: z.number(), recovered: z.number(), recoveredOrders: z.number() }),
});
export type AbandonedList = z.infer<typeof AbandonedList>;

export interface CustomerChange {
  readonly notes?: string;
  readonly tags?: readonly string[];
  readonly marketingConsent?: Consent;
  readonly consentSource?: string;
}
export interface SegmentBody {
  readonly name: string;
  readonly rules: SegmentRules;
}

const e = encodeURIComponent;
const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;

export function createCustomersApi(http: Http) {
  return {
    customers: {
      list: (storeId: string, query: { readonly search?: string; readonly segment?: string; readonly tag?: string; readonly limit?: number; readonly cursor?: string }) => http.json('GET', `${store(storeId)}/sales/customers`, { query, schema: CustomerPage }),
      get: (storeId: string, customerId: string) => http.json('GET', `${store(storeId)}/sales/customers/${e(customerId)}`, { schema: CustomerDetail }),
      update: (storeId: string, customerId: string, body: CustomerChange) => http.json('PATCH', `${store(storeId)}/sales/customers/${e(customerId)}`, { body, schema: CustomerDetail }),
      ofOrder: (storeId: string, orderId: string) => http.json('GET', `${store(storeId)}/sales/orders/${e(orderId)}/customer`, { schema: OrderCustomer }),
    },
    segments: {
      list: (storeId: string) => http.json('GET', `${store(storeId)}/sales/segments`, { schema: z.array(Segment) }),
      create: (storeId: string, body: SegmentBody) => http.json('POST', `${store(storeId)}/sales/segments`, { body, schema: Segment }),
      update: (storeId: string, segmentId: string, body: SegmentBody) => http.json('PUT', `${store(storeId)}/sales/segments/${e(segmentId)}`, { body, schema: Segment }),
      remove: (storeId: string, segmentId: string) => http.empty('DELETE', `${store(storeId)}/sales/segments/${e(segmentId)}`),
    },
    abandoned: {
      list: (storeId: string, query: { readonly limit?: number; readonly cursor?: string }) => http.json('GET', `${store(storeId)}/abandoned-carts`, { query, schema: AbandonedList }),
    },
  };
}
