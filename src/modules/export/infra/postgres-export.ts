// ExportRepository on Postgres: one read-only SELECT per file, inside the store's own transaction
// (withStore), so row level security holds the file to this store; every statement names the store as well.
// The columns come out in the order of domain/kinds.ts. Amounts are written as ordinary amounts (`45.00`, the digits of the
// currency), the currency being the column before them (spec 14, audit item 15).
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import type { ExportRepository } from '../application/ports.ts';
import type { Cell } from '../domain/csv.ts';
import type { ExportKind } from '../domain/kinds.ts';

const big = (value: string | null): Cell => (value === null ? null : BigInt(value));

/** An amount in the smallest unit as the ordinary amount a person reads in a spreadsheet: `4500` in SAR is `45.00`. */
function amount(minor: string | null, currency: string): Cell {
  if (minor === null) return null;
  return isCurrencyCode(currency) ? formatMoney(money(BigInt(minor), currency)) : minor;
}

interface ProductRow {
  handle: string;
  status: string;
  title_ar: string;
  title_en: string;
  variant_ar: string | null;
  variant_en: string | null;
  sku: string | null;
  currency: string;
  price: string | null;
  compare_at: string | null;
  available: number | null;
  created_at: Date;
}

interface OrderRow {
  number: string;
  created_at: Date;
  status: string;
  fulfilment_status: string;
  payment_status: string;
  payment_method: string;
  currency: string;
  subtotal: string;
  discount: string;
  delivery: string;
  cod_fee: string;
  total: string;
  contact_name: string;
  phone: string;
  contact_email: string | null;
  city: string | null;
  address: string | null;
  channel: string;
}

interface ShopperRow {
  name: string;
  phone: string;
  email: string | null;
  orders: string;
  currency: string;
  total: string;
  first_order_at: Date;
  last_order_at: Date;
}

type Page = { readonly rows: readonly (readonly Cell[])[]; readonly next: string | undefined };

const productCells = (x: ProductRow): Cell[] => [x.handle, x.status, x.title_ar, x.title_en, x.variant_ar, x.variant_en, x.sku, x.currency, amount(x.price, x.currency), amount(x.compare_at, x.currency), x.available, x.created_at];
const orderCells = (x: OrderRow): Cell[] => [big(x.number), x.created_at, x.status, x.fulfilment_status, x.payment_status, x.payment_method, x.currency, amount(x.subtotal, x.currency), amount(x.discount, x.currency), amount(x.delivery, x.currency), amount(x.cod_fee, x.currency), amount(x.total, x.currency), x.contact_name, x.phone, x.contact_email, x.city, x.address, x.channel];
const shopperCells = (x: ShopperRow): Cell[] => [x.name, x.phone, x.email, big(x.orders), x.currency, amount(x.total, x.currency), x.first_order_at, x.last_order_at];

/** The product rows after `after` (created_at, product, position, variant), or all of them; `limit` null is no limit. */
function productQuery(storeId: string, after: readonly string[] | undefined, limit: number | null) {
  const zero = '00000000-0000-0000-0000-000000000000';
  const from = after === undefined ? sql`` : sql`AND (p.created_at, p.id, coalesce(v.position, -1), coalesce(v.id, ${zero}::uuid)) > (${after[0]}::timestamptz, ${after[1]}::uuid, ${after[2]}::integer, ${after[3]}::uuid)`;
  return sql<ProductRow & { id: string; position: number; variant_id: string; at_text: string }>`
    SELECT p.handle, p.status, p.title_ar, p.title_en, v.title_ar AS variant_ar, v.title_en AS variant_en, v.sku,
           (SELECT currency FROM current_store()) AS currency,
           v.price_amount::text AS price, v.compare_at_amount::text AS compare_at, v.available, p.created_at,
           p.id, coalesce(v.position, -1) AS position, coalesce(v.id, ${zero}::uuid) AS variant_id, p.created_at::text AS at_text
      FROM catalog_products p
      LEFT JOIN catalog_variants v ON v.store_id = p.store_id AND v.product_id = p.id AND v.archived_at IS NULL
     WHERE p.store_id = ${storeId} ${from}
     ORDER BY p.created_at, p.id, coalesce(v.position, -1), coalesce(v.id, ${zero}::uuid) LIMIT ${limit}`;
}

function orderQuery(storeId: string, after: string, limit: number | null) {
  return sql<OrderRow>`
    SELECT o.number::text AS number, o.created_at, o.status, o.fulfilment_status, o.payment_status, o.payment_method, o.currency,
           o.subtotal_minor::text AS subtotal, o.discount_minor::text AS discount, o.delivery_minor::text AS delivery,
           o.cod_fee_minor::text AS cod_fee, o.total_minor::text AS total, o.contact_name, o.phone, o.contact_email,
           a.city, nullif(btrim(coalesce(a.line1, '') || ' ' || coalesce(a.line2, '')), '') AS address, o.channel
      FROM orders o
      LEFT JOIN order_addresses a ON a.store_id = o.store_id AND a.order_id = o.id
     WHERE o.store_id = ${storeId} AND o.number > ${after}::bigint
     ORDER BY o.number LIMIT ${limit}`;
}

/** A shopper is a phone number: the name and the e-mail are the latest the number gave. In phone order when paged. */
function shopperQuery(storeId: string, after: string, limit: number | null) {
  const order = limit === null ? sql`min(created_at), phone` : sql`phone`;
  return sql<ShopperRow>`
    SELECT (array_agg(contact_name ORDER BY created_at DESC, number DESC))[1] AS name, phone,
           (array_agg(contact_email ORDER BY created_at DESC, number DESC) FILTER (WHERE contact_email IS NOT NULL AND contact_email <> ''))[1] AS email,
           count(*)::text AS orders, max(currency) AS currency,
           coalesce(sum(total_minor) FILTER (WHERE status IN ('pending_confirmation', 'confirmed', 'completed')), 0)::text AS total,
           min(created_at) AS first_order_at, max(created_at) AS last_order_at
      FROM orders WHERE store_id = ${storeId} AND phone > ${after}
     GROUP BY phone ORDER BY ${order} LIMIT ${limit}`;
}

export function createPostgresExport(db: Pick<Database, 'withStore'>): ExportRepository {
  return {
    rows: (storeId, kind) =>
      db.withStore(storeId, async (tx) => {
        if (kind === 'products') return (await productQuery(storeId, undefined, null).execute(tx)).rows.map(productCells);
        if (kind === 'orders') return (await orderQuery(storeId, '0', null).execute(tx)).rows.map(orderCells);
        return (await shopperQuery(storeId, '', null).execute(tx)).rows.map(shopperCells);
      }),
  };
}

/** The same files a page at a time, each page in a short transaction of its own (spec 18.10: a big store holds none open). */
export function createPostgresExportPages(db: Pick<Database, 'withStore'>): { page(storeId: string, kind: ExportKind, cursor: string | undefined, limit: number): Promise<Page> } {
  return {
    page: (storeId, kind, cursor, limit) =>
      db.withStore(storeId, async (tx): Promise<Page> => {
        if (kind === 'products') {
          const found = (await productQuery(storeId, cursor === undefined ? undefined : cursor.split('|'), limit).execute(tx)).rows;
          const last = found.at(-1);
          return { rows: found.map(productCells), next: found.length < limit || last === undefined ? undefined : [last.at_text, last.id, String(last.position), last.variant_id].join('|') };
        }
        if (kind === 'orders') {
          const found = (await orderQuery(storeId, cursor ?? '0', limit).execute(tx)).rows;
          return { rows: found.map(orderCells), next: found.length < limit ? undefined : found.at(-1)?.number };
        }
        const found = (await shopperQuery(storeId, cursor ?? '', limit).execute(tx)).rows;
        return { rows: found.map(shopperCells), next: found.length < limit ? undefined : found.at(-1)?.phone };
      }),
  };
}
