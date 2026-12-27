// The numbers of a store's visits for a period (spec 18.11, TRF-12). Counts only: rates are the reader's division.
import { SOURCES, type Source } from './sources.ts';
import type { Device } from './agents.ts';
import type { PageType } from './hit.ts';

export const GRAINS = ['day', 'week', 'month'] as const;
export type Grain = (typeof GRAINS)[number];
/** The longest period one question may ask for. */
export const MAX_DAYS = 400;
export const TOP_ROWS = 20;

export interface Steps {
  readonly sessions: number;
  readonly visitors: number;
  /** Sessions that viewed a product, or went further. */
  readonly viewedProduct: number;
  readonly addedToCart: number;
  readonly reachedCheckout: number;
  readonly ordered: number;
  /** Orders placed: one session may place more than one. */
  readonly orders: number;
}

export interface TrafficReport {
  readonly timeZone: string;
  readonly grain: Grain;
  readonly from: string;
  readonly to: string;
  readonly totals: Steps;
  /** Buckets in the store's own time, oldest first; a bucket with nothing in it is absent. */
  readonly series: readonly { readonly date: string; readonly sessions: number; readonly visitors: number; readonly orders: number }[];
  readonly sources: readonly (Steps & { readonly source: Source })[];
  readonly campaigns: readonly (Steps & { readonly campaign: string; readonly utmSource: string; readonly utmMedium: string })[];
  readonly landingPages: readonly (Steps & { readonly page: PageType; readonly id: string; readonly titleAr: string; readonly titleEn: string })[];
  readonly products: readonly { readonly productId: string; readonly titleAr: string; readonly titleEn: string; readonly viewed: number; readonly addedToCart: number }[];
  readonly devices: readonly (Steps & { readonly device: Device })[];
}

export function isGrain(value: string): value is Grain {
  return (GRAINS as readonly string[]).includes(value);
}

export function asSource(value: string): Source {
  return SOURCES.find((s) => s === value) ?? 'direct';
}
