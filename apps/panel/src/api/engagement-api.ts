// The marketing calls of the panel (spec 18.15): reviews and their moderation, e-mail campaigns and the offers after a
// purchase, under /v1/stores/:storeId/marketing. Money is text of minor units; dates are ISO text.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const REVIEW_STATUS = z.enum(['pending', 'approved', 'hidden']);
export type ReviewStatus = z.infer<typeof REVIEW_STATUS>;

export const Review = z.object({
  id: z.string(),
  productId: z.string(),
  productTitleAr: z.string(),
  productTitleEn: z.string(),
  orderNumber: z.number(),
  rating: z.number(),
  title: z.string(),
  body: z.string(),
  author: z.string(),
  status: REVIEW_STATUS,
  reply: z.string().nullable(),
  photos: z.array(z.string()),
  createdAt: z.string(),
});
export type Review = z.infer<typeof Review>;

const ReviewList = z.object({ items: z.array(Review), total: z.number(), pageSize: z.number() });
export const ReviewSettings = z.object({ publishMode: z.enum(['hold', 'auto']), invites: z.boolean(), blockedWords: z.array(z.string()) });
export type ReviewSettings = z.infer<typeof ReviewSettings>;

export type Block =
  | { readonly type: 'heading'; readonly text: string }
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mediaId: string; readonly alt: string }
  | { readonly type: 'button'; readonly label: string; readonly path: string }
  | { readonly type: 'products'; readonly productIds: readonly string[] };

const BLOCK = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), text: z.string() }),
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('image'), mediaId: z.string(), alt: z.string() }),
  z.object({ type: z.literal('button'), label: z.string(), path: z.string() }),
  z.object({ type: z.literal('products'), productIds: z.array(z.string()) }),
]);
const VERSION = z.object({ subject: z.string(), blocks: z.array(BLOCK) });

export const Campaign = z.object({
  id: z.string(),
  name: z.string(),
  segmentId: z.string().nullable(),
  content: z.object({ ar: VERSION.optional(), en: VERSION.optional() }),
  status: z.enum(['draft', 'scheduled', 'sending', 'paused', 'sent']),
  scheduledAt: z.string().nullable(),
  createdAt: z.string(),
});
export type Campaign = z.infer<typeof Campaign>;
interface Version {
  readonly subject: string;
  readonly blocks: readonly Block[];
}
export interface Content {
  readonly ar?: Version | undefined;
  readonly en?: Version | undefined;
}

const Results = z.object({ recipients: z.number(), sent: z.number(), failed: z.number(), unsubscribed: z.number(), clicks: z.number(), orders: z.number(), revenueMinor: z.string(), currency: z.string() });
export const CampaignDetail = z.object({ campaign: Campaign, results: Results, audience: z.number() });
export type CampaignDetail = z.infer<typeof CampaignDetail>;

export interface CampaignBody {
  readonly name: string;
  readonly segmentId: string | null;
  readonly content: Content;
}

export const Offer = z.object({
  id: z.string(),
  name: z.string(),
  trigger: z.object({ kind: z.enum(['any', 'product', 'category']), id: z.string().nullable() }),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  status: z.enum(['draft', 'active', 'paused']),
  splitPercent: z.number(),
  versions: z.array(z.object({ code: z.enum(['a', 'b']), productId: z.string(), variantId: z.string().nullable(), percent: z.number(), headlineAr: z.string(), headlineEn: z.string() })),
});
export type Offer = z.infer<typeof Offer>;

export const OfferReport = z.object({
  offer: Offer,
  versions: z.array(z.object({ code: z.enum(['a', 'b']), shown: z.number(), accepted: z.number(), revenueMinor: z.string() })),
  verdict: z.enum(['single', 'too_few', 'even', 'a', 'b']),
});
export type OfferReport = z.infer<typeof OfferReport>;

export interface OfferBody {
  readonly name: string;
  readonly trigger: { readonly kind: 'any' | 'product' | 'category'; readonly id: string | null };
  readonly startsAt: string | null;
  readonly endsAt: string | null;
  readonly splitPercent: number;
  readonly versions: readonly { readonly productId: string; readonly percent: number; readonly headlineAr: string; readonly headlineEn: string }[];
}

const Id = z.object({ id: z.string() });
const e = encodeURIComponent;
const base = (storeId: string): string => `/v1/stores/${e(storeId)}/marketing`;

export function createEngagementApi(http: Http) {
  return {
    reviews: {
      list: (storeId: string, query: { readonly status?: string; readonly page?: number }) => http.json('GET', `${base(storeId)}/reviews`, { query, schema: ReviewList }),
      settings: (storeId: string) => http.json('GET', `${base(storeId)}/reviews/settings`, { schema: ReviewSettings }),
      saveSettings: (storeId: string, body: ReviewSettings) => http.json('PUT', `${base(storeId)}/reviews/settings`, { body, schema: ReviewSettings }),
      approve: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/reviews/${e(id)}/approve`),
      hide: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/reviews/${e(id)}/hide`),
      remove: (storeId: string, id: string) => http.empty('DELETE', `${base(storeId)}/reviews/${e(id)}`),
      reply: (storeId: string, id: string, text: string) => http.empty('POST', `${base(storeId)}/reviews/${e(id)}/reply`, { body: { text } }),
    },
    campaigns: {
      list: (storeId: string) => http.json('GET', `${base(storeId)}/campaigns`, { schema: z.object({ items: z.array(Campaign) }) }),
      get: (storeId: string, id: string) => http.json('GET', `${base(storeId)}/campaigns/${e(id)}`, { schema: CampaignDetail }),
      create: (storeId: string, body: CampaignBody) => http.json('POST', `${base(storeId)}/campaigns`, { body, schema: Id }),
      update: (storeId: string, id: string, body: CampaignBody) => http.empty('PUT', `${base(storeId)}/campaigns/${e(id)}`, { body }),
      remove: (storeId: string, id: string) => http.empty('DELETE', `${base(storeId)}/campaigns/${e(id)}`),
      preview: (storeId: string, id: string, language: 'ar' | 'en') => http.json('GET', `${base(storeId)}/campaigns/${e(id)}/preview`, { query: { language }, schema: z.object({ subject: z.string(), text: z.string() }) }),
      test: (storeId: string, id: string, language: 'ar' | 'en') => http.json('POST', `${base(storeId)}/campaigns/${e(id)}/test`, { body: { language }, schema: z.object({ to: z.string() }) }),
      send: (storeId: string, id: string, at: string | undefined) => http.empty('POST', `${base(storeId)}/campaigns/${e(id)}/send`, { body: at === undefined ? {} : { at } }),
      pause: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/campaigns/${e(id)}/pause`, { body: {} }),
      resume: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/campaigns/${e(id)}/resume`, { body: {} }),
    },
    offers: {
      list: (storeId: string) => http.json('GET', `${base(storeId)}/offers`, { schema: z.object({ items: z.array(OfferReport) }) }),
      create: (storeId: string, body: OfferBody) => http.json('POST', `${base(storeId)}/offers`, { body, schema: Id }),
      remove: (storeId: string, id: string) => http.empty('DELETE', `${base(storeId)}/offers/${e(id)}`),
      activate: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/offers/${e(id)}/activate`, { body: {} }),
      pause: (storeId: string, id: string) => http.empty('POST', `${base(storeId)}/offers/${e(id)}/pause`, { body: {} }),
    },
  };
}
