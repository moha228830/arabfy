// HeadSource on Postgres (spec 11.3): what the engine's own head needs to know
// about a page, read through the public views (spec 5.2) in one short
// transaction on the application role's pool, so a page costs no extra
// connection. The theme's data is loaded separately by the render worker.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../../kernel/db/index.ts';
import type { HeadFacts, HeadSource, SubjectFacts } from '../../application/storefront/index.ts';
import type { HandleSubject } from '../../application/storefront/routes.ts';
import { LOCALES, type Locale } from '../../domain/contract.ts';
import { safeText } from '../data/locale-text.ts';
import { viewsFor } from '../data/views.ts';
import { collectionSubject, pageSubject, productSubject } from './head-subjects.ts';

const HANDLE_MAX = 255;

function isLocale(value: string): value is Locale {
  return LOCALES.some((locale) => locale === value);
}

interface ProfileRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly locales: readonly string[];
  readonly primary_locale: string;
  readonly published_version_id: string | null;
  readonly revision: string;
  readonly paused: boolean;
}

function shopFacts(row: ProfileRow): HeadFacts['shop'] {
  const locales = row.locales.filter(isLocale);
  return {
    name: { ar: row.name_ar, en: row.name_en },
    primaryLocale: isLocale(row.primary_locale) ? row.primary_locale : (locales[0] ?? 'ar'),
    locales,
    paused: row.paused,
  };
}

function subjectOf(tx: Tx, kind: HandleSubject, handle: string, suggestions: boolean): Promise<SubjectFacts> {
  const views = viewsFor(suggestions);
  if (kind === 'product') return productSubject(tx, handle, views);
  return kind === 'collection' ? collectionSubject(tx, handle, views) : pageSubject(tx, handle, views);
}

export function createPostgresHeadSource(db: Database): HeadSource {
  return {
    load: (storeId, ask, options) =>
      db.withStore(storeId, async (tx): Promise<HeadFacts | undefined> => {
        // The revision is read in the FIRST statement, before any data a page shows (spec 11.6, THM-13).
        // The published version rides on the profile query: one round trip answers all three.
        const profile = options.publishedVersion
          ? await sql<ProfileRow>`
              SELECT name_ar, name_en, locales, primary_locale, (SELECT paused_at IS NOT NULL FROM current_store()) AS paused,
                     COALESCE((SELECT revision FROM store_revision WHERE store_id = ${storeId}), 0)::text AS revision,
                     (SELECT id FROM theme_versions WHERE store_id = ${storeId} AND status = 'published') AS published_version_id
              FROM pub_stores_profile`.execute(tx)
          : await sql<ProfileRow>`
              SELECT name_ar, name_en, locales, primary_locale, (SELECT paused_at IS NOT NULL FROM current_store()) AS paused,
                     COALESCE((SELECT revision FROM store_revision WHERE store_id = ${storeId}), 0)::text AS revision,
                     NULL::uuid AS published_version_id
              FROM pub_stores_profile`.execute(tx);
        const row = profile.rows[0];
        if (row === undefined) return undefined;
        const shop = shopFacts(row);
        const publishedVersionId = row.published_version_id ?? undefined;
        const revision = Number(row.revision);
        if (ask === undefined) return { revision, shop, subject: { status: 'none' }, publishedVersionId };
        const handle = safeText(ask.handle, HANDLE_MAX);
        if (handle === undefined) return { revision, shop, subject: { status: 'missing' }, publishedVersionId };

        const subject = await subjectOf(tx, ask.kind, handle, options.suggestions);
        return { revision, shop, subject, publishedVersionId };
      }),
  };
}
