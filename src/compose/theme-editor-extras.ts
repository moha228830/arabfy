// What the theme editor's approval window and history take from other modules, composed here so no module imports
// another (spec 5.2): the AI's draft products and pages through the catalog's and the content's own operations (never
// a table of the editor's own), the store's clock, and who a member is.
import { sql } from 'kysely';
import type { Actor } from '../kernel/actor.ts';
import type { Database } from '../kernel/db/index.ts';
import { AppError } from '../kernel/errors.ts';
import { isCurrencyCode } from '../kernel/money/currencies.ts';
import { timeZoneOf } from '../modules/overview/index.ts';
import type { EditorFacts, EditorSuggestions } from '../modules/themes/index.ts';

/** How many drafts of each kind the window lists; a store the AI filled beyond this still approves the first ones. */
export const SUGGESTED_MAX = 50;

/** What the adapter uses of the catalog and the content services: they satisfy it as they are, and a test needs no more than this. */
export interface SuggestionsDeps {
  readonly catalog: {
    listProducts(actor: Actor, input: { readonly status: 'draft'; readonly limit: number }): Promise<{ readonly items: readonly { readonly id: string }[] }>;
    getProduct(actor: Actor, id: string): Promise<{ readonly id: string; readonly titleAr: string; readonly titleEn: string; readonly createdByJob?: string | undefined }>;
    publishProduct(actor: Actor, id: string): Promise<unknown>;
  };
  readonly content: {
    listAiDraftPages(actor: Actor, limit: number): Promise<readonly { readonly handle: string; readonly titleAr: string; readonly titleEn: string }[]>;
    updatePage(actor: Actor, handle: string, input: { readonly status: 'active' }): Promise<unknown>;
  };
}

/** Runs one approval through its module's own rules: a refusal is a count, anything else is a fault and goes on up. */
async function attempt(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (error) {
    if (error instanceof AppError) return false;
    throw error;
  }
}

export function createEditorSuggestions({ catalog, content }: SuggestionsDeps): EditorSuggestions {
  return {
    async list(actor) {
      // A member who cannot publish products or pages is not shown suggestions he could only look at.
      const products = actor.scopes.has('write_products')
        ? (await Promise.all((await catalog.listProducts(actor, { status: 'draft', limit: SUGGESTED_MAX })).items.map((item) => catalog.getProduct(actor, item.id))))
            .filter((product) => product.createdByJob !== undefined)
            .map((product) => ({ id: product.id, titleAr: product.titleAr, titleEn: product.titleEn }))
        : [];
      const pages = actor.scopes.has('write_content') ? (await content.listAiDraftPages(actor, SUGGESTED_MAX)).map((page) => ({ handle: page.handle, titleAr: page.titleAr, titleEn: page.titleEn })) : [];
      return { products, pages };
    },

    async approve(actor, input) {
      let products = 0;
      let pages = 0;
      let failed = 0;
      // Each through the module's own rule (a product still needs its variant, a page its title): one that refuses is counted, the rest go on.
      for (const id of input.products) {
        if (await attempt(() => catalog.publishProduct(actor, id))) products += 1;
        else failed += 1;
      }
      for (const handle of input.pages) {
        if (await attempt(() => content.updatePage(actor, handle, { status: 'active' }))) pages += 1;
        else failed += 1;
      }
      return { products, pages, failed };
    },
  };
}

export function createEditorFacts(deps: { readonly db: Pick<Database, 'withStore'>; readonly emailsOf: (accountIds: readonly string[]) => Promise<ReadonlyMap<string, string>> }): EditorFacts {
  return {
    timeZone: (storeId) =>
      deps.db.withStore(storeId, async (tx) => {
        const row = (await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx)).rows[0];
        return row !== undefined && isCurrencyCode(row.currency) ? timeZoneOf(row.currency) : 'UTC';
      }),
    labels: (_storeId, accountIds) => deps.emailsOf(accountIds),
  };
}

