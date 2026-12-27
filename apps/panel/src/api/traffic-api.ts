// The panel's call for the visit numbers of a store (spec 18.11).
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const steps = {
  sessions: z.number(),
  visitors: z.number(),
  viewedProduct: z.number(),
  addedToCart: z.number(),
  reachedCheckout: z.number(),
  ordered: z.number(),
  orders: z.number(),
};

export const TrafficReport = z.object({
  timeZone: z.string(),
  grain: z.string(),
  from: z.string(),
  to: z.string(),
  totals: z.object(steps),
  series: z.array(z.object({ date: z.string(), sessions: z.number(), visitors: z.number(), orders: z.number() })),
  sources: z.array(z.object({ source: z.string(), ...steps })),
  campaigns: z.array(z.object({ campaign: z.string(), utmSource: z.string(), utmMedium: z.string(), ...steps })),
  landingPages: z.array(z.object({ page: z.string(), id: z.string(), titleAr: z.string(), titleEn: z.string(), ...steps })),
  products: z.array(z.object({ productId: z.string(), titleAr: z.string(), titleEn: z.string(), viewed: z.number(), addedToCart: z.number() })),
  devices: z.array(z.object({ device: z.string(), ...steps })),
});
export type TrafficReport = z.infer<typeof TrafficReport>;

/** What the merchant asks for; an empty string is left to the server's default. */
export interface TrafficQuery {
  readonly from: string;
  readonly to: string;
  readonly grain: string;
}

export function createTrafficApi(http: Http) {
  return {
    report: (storeId: string, query: TrafficQuery) => {
      const asked = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== '')).toString();
      return http.json('GET', `/v1/stores/${encodeURIComponent(storeId)}/traffic/report${asked === '' ? '' : `?${asked}`}`, { schema: TrafficReport });
    },
  };
}
