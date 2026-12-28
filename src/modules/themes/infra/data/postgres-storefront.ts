// StorefrontData on Postgres (spec 11.3, 11.6): published data only, through
// the pub_* views, over one REPEATABLE READ READ ONLY transaction as
// arabfy_render. Each call is one data load against the page budget; the
// renderer counts them, this file only answers.
import type { DatabaseConfig } from '../../../../kernel/db/config.ts';
import type { Locale } from '../../domain/contract.ts';
import type { StorefrontData } from '../../domain/storefront-data.ts';
import type { OpenedStorefront } from './opened.ts';
import { createCatalog } from './postgres-catalog.ts';
import { createContent } from './postgres-content.ts';
import { createFieldDecoder } from './postgres-fields.ts';
import { createProfile } from './postgres-profile.ts';
import { reviewPage } from './postgres-reviews.ts';
import { openRenderSession, type RenderSessionOptions } from './render-session.ts';
import { viewsFor } from './views.ts';

/** Opens the store's data for one render, connecting with `config` (tests point it at their own database). */
export async function openPostgresStorefrontWith(
  config: DatabaseConfig,
  storeId: string,
  locale: Locale,
  options: RenderSessionOptions = {},
  mediaOrigin?: string,
  suggestions = false,
): Promise<OpenedStorefront> {
  const views = viewsFor(suggestions);
  const session = await openRenderSession(config, storeId, options);
  const profile = createProfile(session);
  const fields = createFieldDecoder(session, locale, () => profile.currency(), views);
  const catalog = createCatalog(session, locale, fields, profile, storeId, mediaOrigin, views);
  const content = createContent(session, locale, fields, views);

  const data: StorefrontData = {
    shop: () => catalog.shop(),
    product: (handle) => catalog.product(handle),
    collection: (handle) => catalog.collection(handle),
    collections: (page) => catalog.collections(page),
    collectionProducts: (handle, page, filters) => catalog.collectionProducts(handle, page, filters),
    allProducts: (page) => catalog.allProducts(page),
    contentEntries: (type, page) => content.contentEntries(type, page),
    page: (handle) => content.page(handle),
    search: (query, page) => catalog.search(query, page),
    productReviews: (productId, page) => reviewPage(session, views, productId, page),
  };
  return { data, close: () => session.close() };
}

/** The renderer's entry (see open.ts): connects as the PG* environment says, over the thread's kept connection (spec 11.6). */
export function openPostgresStorefront(storeId: string, locale: Locale, mediaOrigin?: string, suggestions = false): Promise<OpenedStorefront> {
  return openPostgresStorefrontWith({}, storeId, locale, { persistent: true }, mediaOrigin, suggestions);
}
