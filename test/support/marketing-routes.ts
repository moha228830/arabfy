// The marketing route plugins of m27 B (reviews, campaigns, offers) with test doubles for their use cases, for the
// generated route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). The doubles answer a fixed value and never touch a
// database: what the routes do with the real use cases is asked over HTTP in test/campaigns/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { campaignRoutes } from '../../src/modules/campaigns/http/campaign-routes.ts';
import type { CampaignsService } from '../../src/modules/campaigns/index.ts';
import { offerRoutes } from '../../src/modules/offers/http/offer-routes.ts';
import type { OffersService } from '../../src/modules/offers/index.ts';
import { reviewRoutes } from '../../src/modules/reviews/http/review-routes.ts';
import type { ReviewSettings, ReviewsService } from '../../src/modules/reviews/index.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';
const SETTINGS: ReviewSettings = { publishMode: 'hold', blockedWords: [], invites: true };
const done = (): Promise<void> => Promise.resolve();
const refused = (): Promise<never> => Promise.reject(new Error('not a merchant route'));

const REVIEWS: ReviewsService = {
  list: () => Promise.resolve({ items: [], total: 0, pageSize: 25 }),
  settings: () => Promise.resolve(SETTINGS),
  saveSettings: () => Promise.resolve(SETTINGS),
  approve: done,
  hide: done,
  remove: done,
  reply: done,
  open: refused,
  submit: refused,
  linkFor: refused,
  linkForVisit: refused,
};

const CAMPAIGN = { id: ID, name: 'double', segmentId: null, content: {}, status: 'draft', scheduledAt: null, startedAt: null, finishedAt: null, createdAt: WHEN } as const;
const CAMPAIGNS: CampaignsService = {
  list: () => Promise.resolve([CAMPAIGN]),
  get: () => Promise.resolve({ campaign: CAMPAIGN, results: { recipients: 0, sent: 0, failed: 0, unsubscribed: 0, clicks: 0, orders: 0, revenueMinor: '0', currency: 'SAR' }, audience: 0 }),
  create: () => Promise.resolve({ id: ID }),
  update: done,
  remove: done,
  preview: () => Promise.resolve({ subject: 'double', html: '<p></p>', text: '' }),
  testSend: () => Promise.resolve({ to: 'owner@example.com' }),
  schedule: done,
  pause: done,
  resume: done,
  unsubscribe: refused,
  storeOf: refused,
};

const OFFERS: OffersService = {
  list: () => Promise.resolve([]),
  create: () => Promise.resolve({ id: ID }),
  update: done,
  activate: done,
  pause: done,
  remove: done,
};

export const MARKETING_ROUTE_PLUGINS: readonly RoutePlugin[] = [reviewRoutes({ reviews: REVIEWS }), campaignRoutes({ campaigns: CAMPAIGNS }), offerRoutes({ offers: OFFERS })];
