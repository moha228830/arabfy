// Shop, products and collections from the pub_catalog_* and pub_stores_* views (prev_catalog_* in a preview: DataViews)
// (spec 11.3). The views already hold published data only and no stock count,
// and row level security limits them to the session's store, so nothing here
// filters by store or status; it shapes rows into what a theme may read.
import { LOCALES, type Locale } from '../../domain/contract.ts';
import { isMediaType, mediaPath } from '../../../media/index.ts';
import type {
  CollectionView,
  ImageView,
  MoneyView,
  PageRequest,
  Paginated,
  ProductView,
  ShopView,
  VariantView,
} from '../../domain/storefront-data.ts';
import { pickList, pickText, safeText } from './locale-text.ts';
import { clampPage, emptyPage, paginated, type ClampedPage } from './page-request.ts';
import type { FieldDecoder } from './postgres-fields.ts';
import type { Profile, ProfileRow } from './postgres-profile.ts';
import type { RenderSession } from './render-session.ts';
import { PUBLISHED_VIEWS, type DataViews } from './views.ts';

const HANDLE_MAX = 200;
const QUERY_MAX = 200;

interface ProductRow {
  readonly id: string;
  readonly handle: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly option_names_ar: string[];
  readonly option_names_en: string[];
  readonly fields: unknown;
  readonly in_stock: boolean;
  readonly suggested: boolean;
}

interface VariantRow {
  readonly id: string;
  readonly product_id: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly option_values_ar: string[];
  readonly option_values_en: string[];
  readonly price_amount: string;
  readonly compare_at_amount: string | null;
  readonly sku: string | null;
  readonly in_stock: boolean;
  readonly currency: string;
}

interface ImageRow {
  readonly product_id: string;
  readonly src: string;
  readonly alt_ar: string;
  readonly alt_en: string;
  readonly width: number;
  readonly height: number;
}

interface CollectionRow {
  readonly id: string;
  readonly handle: string;
  readonly title_ar: string;
  readonly title_en: string;
  readonly description_ar: string;
  readonly description_en: string;
  readonly image_src: string | null;
  readonly image_alt_ar: string | null;
  readonly image_alt_en: string | null;
  readonly image_width: number | null;
  readonly image_height: number | null;
  readonly fields: unknown;
  readonly product_count: number;
  readonly suggested: boolean;
}

interface IdRow {
  readonly id: string;
  readonly total: number;
}

/** The SQL of an ordered list of ids, given the placeholders of its LIMIT and OFFSET. */
type ListSql = (limit: string, offset: string) => string;

const PRODUCT_COLUMNS = `p.id, p.handle, p.title_ar, p.title_en, p.description_ar, p.description_en,
  p.option_names_ar, p.option_names_en, p.fields, p.in_stock`;

const COLLECTION_COLUMNS = `c.id, c.handle, c.title_ar, c.title_en, c.description_ar, c.description_en,
  c.image_src, c.image_alt_ar, c.image_alt_en, c.image_width, c.image_height, c.fields, c.product_count`;

function isLocale(value: string): value is Locale {
  return LOCALES.some((l) => l === value);
}

function money(amount: string, currency: string): MoneyView {
  return { amount, currency };
}

export interface Catalog {
  shop(): Promise<ShopView>;
  product(handle: string): Promise<ProductView | undefined>;
  allProducts(page: PageRequest): Promise<Paginated<ProductView>>;
  search(query: string, page: PageRequest): Promise<Paginated<ProductView>>;
  collection(handle: string): Promise<CollectionView | undefined>;
  collections(page: PageRequest): Promise<Paginated<CollectionView>>;
  collectionProducts(handle: string, page: PageRequest): Promise<Paginated<ProductView>>;
}

/** The logo of the profile as a picture on the media host (spec 4.2); none when the profile has none or the render knows no media host. */
function logoOf(row: ProfileRow, storeId: string, name: string, mediaOrigin: string | undefined): ImageView | undefined {
  if (mediaOrigin === undefined || row.logo_media_id === null || row.logo_content_type === null || !isMediaType(row.logo_content_type)) return undefined;
  return { src: `${mediaOrigin}${mediaPath(storeId, { id: row.logo_media_id, contentType: row.logo_content_type })}`, alt: name, width: 0, height: 0 };
}

export function createCatalog(session: RenderSession, locale: Locale, fields: FieldDecoder, profile: Profile, storeId: string, mediaOrigin?: string, views: DataViews = PUBLISHED_VIEWS): Catalog {
  // The columns of a product and of a collection, with the views' own `suggested` (a constant false on a store address).
  const productColumns = `${PRODUCT_COLUMNS}, ${views.suggested('p')}`;
  const collectionColumns = `${COLLECTION_COLUMNS}, ${views.suggested('c')}`;

  async function toProducts(rows: readonly ProductRow[]): Promise<ProductView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [variantRows, imageRows, decoded] = await Promise.all([
      session.query<VariantRow>(
        `SELECT id, product_id, title_ar, title_en, option_values_ar, option_values_en, price_amount,
                compare_at_amount, sku, in_stock, currency
           FROM ${views.variants} WHERE product_id = ANY($1::uuid[]) ORDER BY position, id`,
        [ids],
      ),
      session.query<ImageRow>(
        `SELECT product_id, src, alt_ar, alt_en, width, height
           FROM ${views.images} WHERE product_id = ANY($1::uuid[]) ORDER BY position, id`,
        [ids],
      ),
      fields.decode(rows.map((r) => r.fields)),
    ]);
    const variantsOf = Map.groupBy(variantRows.rows, (v) => v.product_id);
    const imagesOf = Map.groupBy(imageRows.rows, (i) => i.product_id);
    return rows.map((row, index) => {
      const variants = (variantsOf.get(row.id) ?? []).map((v) => toVariant(v, locale));
      const images: ImageView[] = (imagesOf.get(row.id) ?? []).map((i) => ({
        src: i.src,
        alt: pickText(locale, i.alt_ar, i.alt_en),
        width: i.width,
        height: i.height,
      }));
      return {
        id: row.id,
        handle: row.handle,
        title: pickText(locale, row.title_ar, row.title_en),
        description: pickText(locale, row.description_ar, row.description_en),
        images,
        options: pickList(locale, row.option_names_ar, row.option_names_en),
        variants,
        available: row.in_stock,
        ...priceRange(variants),
        suggested: row.suggested,
        fields: decoded[index] ?? {},
      };
    });
  }

  async function toCollections(rows: readonly CollectionRow[]): Promise<CollectionView[]> {
    const decoded = await fields.decode(rows.map((r) => r.fields));
    return rows.map((row, index) => ({
      id: row.id,
      handle: row.handle,
      title: pickText(locale, row.title_ar, row.title_en),
      description: pickText(locale, row.description_ar, row.description_en),
      image:
        row.image_src === null || row.image_width === null || row.image_height === null
          ? undefined
          : {
              src: row.image_src,
              alt: pickText(locale, row.image_alt_ar, row.image_alt_en),
              width: row.image_width,
              height: row.image_height,
            },
      productCount: row.product_count,
      suggested: row.suggested,
      fields: decoded[index] ?? {},
    }));
  }

  /**
   * One page of ids in list order, with the size of the whole list. The list query orders and
   * limits on ids alone, so nothing heavy (stock, counts, text) is computed for a row that is not
   * on the page; the page's rows are then read by id. A page past the end has no row to carry the
   * total, so the same list is asked for its first row.
   */
  async function pageOfIds(
    clamped: ClampedPage,
    listSql: ListSql,
    values: readonly unknown[],
  ): Promise<{ readonly ids: string[]; readonly total: number }> {
    const sql = listSql(`$${values.length + 1}`, `$${values.length + 2}`);
    const page = await session.query<IdRow>(sql, [...values, clamped.pageSize, clamped.offset]);
    const first = page.rows[0];
    if (first !== undefined) return { ids: page.rows.map((r) => r.id), total: first.total };
    if (clamped.offset === 0) return { ids: [], total: 0 };
    const head = await session.query<IdRow>(sql, [...values, 1, 0]);
    return { ids: [], total: head.rows[0]?.total ?? 0 };
  }

  async function productPage(request: PageRequest, listSql: ListSql, values: readonly unknown[]): Promise<Paginated<ProductView>> {
    const clamped = clampPage(request);
    const { ids, total } = await pageOfIds(clamped, listSql, values);
    if (ids.length === 0) return paginated(clamped, [], total);
    const r = await session.query<ProductRow>(`SELECT ${productColumns} FROM ${views.products} p WHERE p.id = ANY($1::uuid[])`, [ids]);
    const byId = new Map(r.rows.map((row) => [row.id, row]));
    return paginated(clamped, await toProducts(ids.flatMap((id) => byId.get(id) ?? [])), total);
  }

  return {
    async shop() {
      const row = await profile.load();
      const locales = row.locales.filter(isLocale);
      const primary = isLocale(row.primary_locale) ? row.primary_locale : (locales[0] ?? 'ar');
      return {
        name: pickText(locale, row.name_ar, row.name_en),
        currency: row.currency,
        locales,
        primaryLocale: primary,
        email: row.email ?? undefined,
        phone: row.phone ?? undefined,
        whatsapp: row.whatsapp ?? undefined,
        description: pickText(locale, row.description_ar, row.description_en),
        logo: logoOf(row, storeId, pickText(locale, row.name_ar, row.name_en), mediaOrigin),
      };
    },

    async product(handle) {
      const safe = safeText(handle, HANDLE_MAX);
      if (safe === undefined || safe === '') return undefined;
      const r = await session.query<ProductRow>(`SELECT ${productColumns} FROM ${views.products} p WHERE p.handle = $1`, [safe]);
      return (await toProducts(r.rows))[0];
    },

    allProducts(request) {
      return productPage(
        request,
        (limit, offset) =>
          `SELECT p.id, count(*) OVER ()::int AS total FROM ${views.products} p
            ORDER BY p.created_at DESC, p.id DESC LIMIT ${limit} OFFSET ${offset}`,
        [],
      );
    },

    search(query, request) {
      // Folded by the same function that folded the stored text (spec 9.3). Wildcards are plain
      // characters: strpos, not LIKE. An empty query matches nothing, not everything.
      const text = query.replaceAll('\u0000', '').slice(0, QUERY_MAX);
      const match = `strpos(p.search_text, q.n) > 0 OR EXISTS (
        SELECT 1 FROM ${views.variants} v
         WHERE v.product_id = p.id AND v.sku IS NOT NULL AND strpos(catalog_search_normalize(v.sku), q.n) > 0)`;
      const from = `FROM ${views.products} p CROSS JOIN (SELECT catalog_search_normalize($1::text) AS n) q
        WHERE q.n <> '' AND (${match})`;
      return productPage(
        request,
        (limit, offset) =>
          `SELECT p.id, count(*) OVER ()::int AS total ${from}
            ORDER BY strpos(p.search_text, q.n) = 0, strpos(p.search_text, q.n), p.created_at DESC, p.id DESC
            LIMIT ${limit} OFFSET ${offset}`,
        [text],
      );
    },

    async collection(handle) {
      const safe = safeText(handle, HANDLE_MAX);
      if (safe === undefined || safe === '') return undefined;
      const r = await session.query<CollectionRow>(
        `SELECT ${collectionColumns} FROM ${views.collections} c WHERE c.handle = $1`,
        [safe],
      );
      return (await toCollections(r.rows))[0];
    },

    async collections(request) {
      const clamped = clampPage(request);
      const { ids, total } = await pageOfIds(
        clamped,
        (limit, offset) =>
          `SELECT c.id, count(*) OVER ()::int AS total FROM ${views.collections} c
            ORDER BY c.position, c.created_at, c.id LIMIT ${limit} OFFSET ${offset}`,
        [],
      );
      if (ids.length === 0) return paginated(clamped, [], total);
      const r = await session.query<CollectionRow>(
        `SELECT ${collectionColumns} FROM ${views.collections} c WHERE c.id = ANY($1::uuid[])`,
        [ids],
      );
      const byId = new Map(r.rows.map((row) => [row.id, row]));
      return paginated(clamped, await toCollections(ids.flatMap((id) => byId.get(id) ?? [])), total);
    },

    async collectionProducts(handle, request) {
      const safe = safeText(handle, HANDLE_MAX);
      if (safe === undefined || safe === '') return emptyPage(request);
      // The link view already holds the published product and the active collection, with the
      // collection's handle and the product's age: the order is read from it alone.
      return productPage(
        request,
        (limit, offset) =>
          `SELECT cp.product_id AS id, count(*) OVER ()::int AS total FROM ${views.collectionProducts} cp
            WHERE cp.collection_handle = $1
            ORDER BY cp.position, cp.product_created_at DESC, cp.product_id DESC LIMIT ${limit} OFFSET ${offset}`,
        [safe],
      );
    },
  };
}

function toVariant(row: VariantRow, locale: Locale): VariantView {
  const options = pickList(locale, row.option_values_ar, row.option_values_en);
  const title = pickText(locale, row.title_ar, row.title_en);
  return {
    id: row.id,
    title: title === '' ? options.join(' / ') : title,
    options,
    price: money(row.price_amount, row.currency),
    compareAtPrice: row.compare_at_amount === null ? undefined : money(row.compare_at_amount, row.currency),
    sku: row.sku ?? undefined,
    available: row.in_stock,
  };
}

function priceRange(variants: readonly VariantView[]): { priceMin: MoneyView; priceMax: MoneyView } {
  const first = variants[0];
  // The view only publishes products that have a variant; zero is a safe answer should that ever change.
  if (first === undefined) return { priceMin: money('0', ''), priceMax: money('0', '') };
  let min = first.price;
  let max = first.price;
  for (const v of variants) {
    if (BigInt(v.price.amount) < BigInt(min.amount)) min = v.price;
    if (BigInt(v.price.amount) > BigInt(max.amount)) max = v.price;
  }
  return { priceMin: min, priceMax: max };
}
