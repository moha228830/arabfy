// The plan and export calls of the panel (spec 14): the plan of the store's owner with what the store
// used, and the three CSV downloads. Kept apart from api.ts so the screen can be registered by one line
// there (`plan: createPlanApi(http, download)`). `download` is the panel's authenticated fetch of a path
// as a file: this file never calls `fetch` itself.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Limit = z.number().int().nonnegative().nullable();

const Plan = z.object({
  code: z.string(),
  nameAr: z.string(),
  nameEn: z.string(),
  limits: z.object({ orders: Limit, stores: Limit, products: Limit, staff: Limit, aiMonthlyMicroUsd: Limit, storageBytes: Limit }),
});

export const PlanOverview = z.object({
  plan: Plan,
  usage: z.object({
    orders: z.object({
      used: z.number().int().nonnegative(),
      allowance: Limit,
      overage: z.number().int().nonnegative(),
      cycleStart: z.string(),
      cycleEnd: z.string(),
      alerted: z.array(z.union([z.literal(80), z.literal(100)])),
    }),
    products: z.number().int().nonnegative(),
    staff: z.number().int().nonnegative(),
    stores: z.number().int().nonnegative(),
    storageBytes: z.number().int().nonnegative(),
  }),
  ai: z.object({ usedMicroUsd: z.number().int().nonnegative(), limitMicroUsd: Limit, monthStart: z.string(), monthEnd: z.string() }),
  upgradeRequestedAt: z.string().nullable(),
});
export type PlanOverview = z.infer<typeof PlanOverview>;

export type ExportKind = 'products' | 'orders' | 'shoppers';

/** Fetches a path with the session and hands back the file's text and the name the server gave it. */
export type Download = (path: string) => Promise<{ readonly filename: string; readonly text: string }>;

export interface PlanApi {
  overview(storeId: string): Promise<PlanOverview>;
  exportFile(storeId: string, kind: ExportKind, lang: 'ar' | 'en'): ReturnType<Download>;
  /** The owner asks the platform for a better plan; refused while an earlier request is open. */
  requestUpgrade(storeId: string): Promise<{ readonly requestedAt: string }>;
}

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;

export function createPlanApi(http: Http, download: Download): PlanApi {
  return {
    overview: (storeId) => http.json('GET', `${store(storeId)}/plan`, { schema: PlanOverview }),
    exportFile: (storeId, kind, lang) => download(`${store(storeId)}/export/${kind}?lang=${lang}`),
    requestUpgrade: (storeId) => http.json('POST', `${store(storeId)}/plan/upgrade-request`, { schema: z.object({ requestedAt: z.string() }) }),
  };
}
