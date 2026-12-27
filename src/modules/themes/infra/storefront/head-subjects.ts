// What the engine's head needs to know about the thing a page is about (spec
// 11.3), read through the public views (spec 5.2) inside the store's snapshot:
// a product (its search-engine fields, its first picture, its lowest price, and
// where an old address of it now points: CAT-7), a collection, a page. Each is
// one query, and a thing that is not published is `missing`, as if it were not
// there.
import { sql } from 'kysely';
import type { Tx } from '../../../../kernel/db/index.ts';
import type { SubjectFacts } from '../../application/storefront/index.ts';
import { PUBLISHED_VIEWS, type DataViews } from '../data/views.ts';

/** The collection every store has: all its products (docs/spec/theme-liquid.md). */
const ALL_PRODUCTS = {
  title: { ar: 'كل المنتجات', en: 'All products' },
  description: { ar: '', en: '' },
};

const MISSING: SubjectFacts = { status: 'missing' };

interface ProductRow {
  readonly id: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly seo_title_ar: string;
  readonly seo_title_en: string;
  readonly seo_description_ar: string;
  readonly seo_description_en: string;
  readonly image: string | null;
  readonly price_amount: string | null;
  readonly currency: string | null;
}

/** A product that was published under another handle: the handle it has now (the view holds published products only). */
async function movedOrMissing(tx: Tx, handle: string): Promise<SubjectFacts> {
  const r = await sql<{ handle: string }>`SELECT handle FROM pub_catalog_product_redirects WHERE old_handle = ${handle}`.execute(tx);
  const moved = r.rows[0];
  return moved === undefined ? MISSING : { status: 'moved', handle: moved.handle };
}

export async function productSubject(tx: Tx, handle: string, views: DataViews = PUBLISHED_VIEWS): Promise<SubjectFacts> {
  const r = await sql<ProductRow>`
    SELECT p.id, p.title_ar, p.title_en, p.description_ar, p.description_en,
           p.seo_title_ar, p.seo_title_en, p.seo_description_ar, p.seo_description_en,
           (SELECT i.src FROM ${sql.raw(views.images)} i WHERE i.product_id = p.id ORDER BY i.position, i.id LIMIT 1) AS image,
           lowest.price_amount::text AS price_amount, lowest.currency
    FROM ${sql.raw(views.products)} p
    LEFT JOIN LATERAL (
      SELECT v.price_amount, v.currency FROM ${sql.raw(views.variants)} v WHERE v.product_id = p.id ORDER BY v.price_amount, v.id LIMIT 1
    ) lowest ON true
    WHERE p.handle = ${handle}`.execute(tx);
  const p = r.rows[0];
  if (p === undefined) return movedOrMissing(tx, handle);
  return {
    status: 'found',
    id: p.id,
    title: { ar: p.title_ar, en: p.title_en },
    description: { ar: p.description_ar, en: p.description_en },
    seo: { title: { ar: p.seo_title_ar, en: p.seo_title_en }, description: { ar: p.seo_description_ar, en: p.seo_description_en } },
    imageSrc: p.image ?? undefined,
    price: p.price_amount === null || p.currency === null ? undefined : { amount: p.price_amount, currency: p.currency },
    template: undefined,
  };
}

export async function collectionSubject(tx: Tx, handle: string, views: DataViews = PUBLISHED_VIEWS): Promise<SubjectFacts> {
  if (handle === 'all') return { status: 'found', ...ALL_PRODUCTS, seo: undefined, imageSrc: undefined, price: undefined, template: undefined };
  const r = await sql<{ id: string; title_ar: string; title_en: string; description_ar: string; description_en: string; image_src: string | null }>`
    SELECT id, title_ar, title_en, description_ar, description_en, image_src
    FROM ${sql.raw(views.collections)} WHERE handle = ${handle}`.execute(tx);
  const c = r.rows[0];
  if (c === undefined) return MISSING;
  return {
    status: 'found',
    id: c.id,
    title: { ar: c.title_ar, en: c.title_en },
    description: { ar: c.description_ar, en: c.description_en },
    seo: undefined,
    imageSrc: c.image_src ?? undefined,
    price: undefined,
    template: undefined,
  };
}

export async function pageSubject(tx: Tx, handle: string, views: DataViews = PUBLISHED_VIEWS): Promise<SubjectFacts> {
  const r = await sql<{ id: string; title_ar: string; title_en: string; body_ar: string; body_en: string; template: string }>`
    SELECT id, title_ar, title_en, body_ar, body_en, template FROM ${sql.raw(views.pages)} WHERE handle = ${handle}`.execute(tx);
  const p = r.rows[0];
  if (p === undefined) return MISSING;
  return {
    status: 'found',
    id: p.id,
    title: { ar: p.title_ar, en: p.title_en },
    description: { ar: p.body_ar, en: p.body_en },
    seo: undefined,
    imageSrc: undefined,
    price: undefined,
    template: p.template,
  };
}
