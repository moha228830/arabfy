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
}

function shopFacts(row: ProfileRow): HeadFacts['shop'] {
  const locales = row.locales.filter(isLocale);
  return {
    name: { ar: row.name_ar, en: row.name_en },
    primaryLocale: isLocale(row.primary_locale) ? row.primary_locale : (locales[0] ?? 'ar'),
    locales,
  };
}

function subjectOf(tx: Tx, kind: HandleSubject, handle: string): Promise<SubjectFacts> {
  if (kind === 'product') return productSubject(tx, handle);
  return kind === 'collection' ? collectionSubject(tx, handle) : pageSubject(tx, handle);
}

export function createPostgresHeadSource(db: Database): HeadSource {
  return {
    load: (storeId, ask, options) =>
      db.withStore(storeId, async (tx): Promise<HeadFacts | undefined> => {
        // The published version rides on the profile query: one round trip answers both.
        const profile = options.publishedVersion
          ? await sql<ProfileRow>`
              SELECT name_ar, name_en, locales, primary_locale,
                     (SELECT id FROM theme_versions WHERE store_id = ${storeId} AND status = 'published') AS published_version_id
              FROM pub_stores_profile`.execute(tx)
          : await sql<ProfileRow>`
              SELECT name_ar, name_en, locales, primary_locale, NULL::uuid AS published_version_id FROM pub_stores_profile`.execute(tx);
        const row = profile.rows[0];
        if (row === undefined) return undefined;
        const shop = shopFacts(row);
        const publishedVersionId = row.published_version_id ?? undefined;
        if (ask === undefined) return { shop, subject: { status: 'none' }, publishedVersionId };
        const handle = safeText(ask.handle, HANDLE_MAX);
        if (handle === undefined) return { shop, subject: { status: 'missing' }, publishedVersionId };

        const subject = await subjectOf(tx, ask.kind, handle);
        return { shop, subject, publishedVersionId };
      }),
  };
}
