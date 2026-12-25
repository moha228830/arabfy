// What the panel home and the general settings read (src/modules/overview, src/modules/stores/http/profile-routes.ts),
// checked before a screen sees it. A money total is digits in the smallest unit of the store's currency.
import './zod-setup.ts';
import { z } from 'zod';

const LOCALE = z.enum(['ar', 'en']);

export const StoreProfile = z.object({
  nameAr: z.string(),
  nameEn: z.string(),
  descriptionAr: z.string(),
  descriptionEn: z.string(),
  currency: z.string(),
  currencyLocked: z.boolean(),
  locales: z.array(LOCALE),
  primaryLocale: LOCALE,
  subdomain: z.string(),
  status: z.string(),
  /** The store's public address, whole (`https://shop.example.com`). */
  address: z.string(),
  logo: z.object({ mediaId: z.string(), url: z.string() }).nullable(),
});
export type StoreProfile = z.infer<typeof StoreProfile>;

export const Takings = z.object({ minor: z.string(), orders: z.number().int().nonnegative() });

export const LowStockItem = z.object({
  variantId: z.string(),
  productId: z.string(),
  productTitleAr: z.string(),
  productTitleEn: z.string(),
  variantTitleAr: z.string(),
  variantTitleEn: z.string(),
  available: z.number().int(),
  threshold: z.number().int(),
});
export type LowStockItem = z.infer<typeof LowStockItem>;

export const Overview = z.object({
  currency: z.string(),
  timeZone: z.string(),
  lateAfterHours: z.number().int().positive(),
  awaiting: z.object({ count: z.number().int().nonnegative(), late: z.number().int().nonnegative() }),
  /** Orders made (not the ones that ended without a sale), and apart from them the money collected. */
  orders: z.object({ today: Takings, week: Takings }),
  sales: z.object({ today: Takings, week: Takings }),
  /** What the store still has to do before it sells: each is true once done. */
  setup: z.object({ product: z.boolean(), zone: z.boolean(), payment: z.boolean(), published: z.boolean() }),
  lowStock: z.object({ count: z.number().int().nonnegative(), items: z.array(LowStockItem) }),
});
export type Overview = z.infer<typeof Overview>;
