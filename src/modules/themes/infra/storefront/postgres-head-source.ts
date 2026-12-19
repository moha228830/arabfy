// HeadSource on Postgres (spec 11.3): what the engine's own head needs to know
// about a page, read through the public views (spec 5.2) in one short
// transaction on the application role's pool, so a page costs no extra
// connection. The theme's data is loaded separately by the render worker.
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { HeadFacts, HeadSource, SubjectFacts } from '../../application/storefront/index.ts';
import { LOCALES, type Locale } from '../../domain/contract.ts';
import { safeText } from '../data/locale-text.ts';

const HANDLE_MAX = 255;
/** The collection every store has: all its products (docs/spec/theme-liquid.md). */
const ALL_PRODUCTS = {
  title: { ar: 'كل المنتجات', en: 'All products' },
  description: { ar: '', en: '' },
};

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

        let subject: SubjectFacts;
        if (ask.kind === 'product') {
          const r = await sql<{ title_ar: string; title_en: string; description_ar: string; description_en: string; image: string | null }>`
            SELECT p.title_ar, p.title_en, p.description_ar, p.description_en,
                   (SELECT i.src FROM pub_catalog_product_images i WHERE i.product_id = p.id ORDER BY i.position, i.id LIMIT 1) AS image
            FROM pub_catalog_products p WHERE p.handle = ${handle}`.execute(tx);
          const p = r.rows[0];
          subject =
            p === undefined
              ? { status: 'missing' }
              : {
                  status: 'found',
                  title: { ar: p.title_ar, en: p.title_en },
                  description: { ar: p.description_ar, en: p.description_en },
                  imageSrc: p.image ?? undefined,
                  template: undefined,
                };
        } else if (ask.kind === 'collection') {
          if (handle === 'all') {
            subject = { status: 'found', ...ALL_PRODUCTS, imageSrc: undefined, template: undefined };
          } else {
            const r = await sql<{ title_ar: string; title_en: string; description_ar: string; description_en: string; image_src: string | null }>`
              SELECT title_ar, title_en, description_ar, description_en, image_src
              FROM pub_catalog_collections WHERE handle = ${handle}`.execute(tx);
            const c = r.rows[0];
            subject =
              c === undefined
                ? { status: 'missing' }
                : {
                    status: 'found',
                    title: { ar: c.title_ar, en: c.title_en },
                    description: { ar: c.description_ar, en: c.description_en },
                    imageSrc: c.image_src ?? undefined,
                    template: undefined,
                  };
          }
        } else {
          const r = await sql<{ title_ar: string; title_en: string; body_ar: string; body_en: string; template: string }>`
            SELECT title_ar, title_en, body_ar, body_en, template FROM pub_content_pages WHERE handle = ${handle}`.execute(tx);
          const p = r.rows[0];
          subject =
            p === undefined
              ? { status: 'missing' }
              : {
                  status: 'found',
                  title: { ar: p.title_ar, en: p.title_en },
                  description: { ar: p.body_ar, en: p.body_en },
                  imageSrc: undefined,
                  template: p.template,
                };
        }
        return { shop, subject, publishedVersionId };
      }),
  };
}
