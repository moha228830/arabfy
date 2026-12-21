// The product list's bulk calls (spec 9.1): one action on many products, and the CSV import (a dry run, or the
// real thing). The file travels as text inside the body.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

export const BulkResult = z.object({ updated: z.array(z.string()), skipped: z.array(z.object({ id: z.string(), reason: z.string() })) });
export type BulkResult = z.infer<typeof BulkResult>;

export const ImportReport = z.object({
  applied: z.boolean(),
  products: z.number().int().nonnegative(),
  variants: z.number().int().nonnegative(),
  errors: z.array(z.object({ line: z.number().int().nonnegative(), code: z.string() })),
  errorCount: z.number().int().nonnegative(),
  /** Products of the file the store already has (by handle): left out, not wrong. */
  skipped: z.array(z.object({ line: z.number().int().nonnegative(), handle: z.string() })).default([]),
  skippedCount: z.number().int().nonnegative().default(0),
});
export type ImportReport = z.infer<typeof ImportReport>;

export type BulkAction = { readonly kind: 'status'; readonly status: 'draft' | 'active' | 'archived' } | { readonly kind: 'price'; readonly percent: string };

const catalog = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/catalog`;

export function createBulkApi(http: Http) {
  return {
    bulk: {
      update: (storeId: string, body: { readonly ids: readonly string[]; readonly action: BulkAction }) => http.json('POST', `${catalog(storeId)}/products/bulk`, { body, schema: BulkResult }),
      importCsv: (storeId: string, body: { readonly csv: string; readonly apply: boolean }) => http.json('POST', `${catalog(storeId)}/products/import`, { body, schema: ImportReport }),
    },
  };
}
