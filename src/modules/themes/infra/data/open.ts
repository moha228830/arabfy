// The one way a render worker gets its data (spec §11.6). The worker receives a
// DataSourceRef (plain data) and opens the source itself; `close` must release
// every resource it holds (a database connection in the store case), and is
// also what a killed worker loses, which is why the database then rolls the
// read transaction back on its own.
import type { Locale } from '../../domain/contract.ts';
import type { DataSourceRef } from '../../domain/render-types.ts';
import type { OpenedStorefront } from './opened.ts';
import { openPostgresStorefront } from './postgres-storefront.ts';
import { openSampleStorefront } from './sample-storefront.ts';

export type { OpenedStorefront };

export function openStorefrontData(ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  return ref.kind === 'sample' ? openSampleStorefront(locale) : openPostgresStorefront(ref.storeId, locale, ref.mediaOrigin, ref.suggestions === true);
}
