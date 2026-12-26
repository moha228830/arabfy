// The tax module's statements, on ONE store's transaction (spec 18.8).
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { StoredInvoice, TaxTx } from '../application/ports.ts';
import type { TaxClass, TaxCountry } from '../domain/settings.ts';
import type { CreditNoteLineView, CreditNoteView, InvoiceLineView } from '../domain/types.ts';

interface SettingsRow {
  readonly registered: boolean;
  readonly country: string | null;
  readonly tax_number: string;
  readonly rate: string;
  readonly prices_include_tax: boolean;
  readonly tax_shipping: boolean;
  readonly tax_cod_fee: boolean;
  readonly seller_name_ar: string;
  readonly seller_name_en: string;
  readonly seller_address_ar: string;
  readonly seller_address_en: string;
  readonly updated_at: Date;
}

interface InvoiceRow {
  readonly id: string;
  readonly number: string;
  readonly order_id: string;
  readonly order_number: string;
  readonly issued_at: Date;
  readonly currency: string;
  readonly payment_method: string;
  readonly country: string;
  readonly tax_number: string;
  readonly seller_name_ar: string;
  readonly seller_name_en: string;
  readonly seller_address_ar: string;
  readonly seller_address_en: string;
  readonly buyer_name: string;
  readonly buyer_phone: string;
  readonly buyer_address: string;
  readonly rate: string;
  readonly inclusive: boolean;
  readonly lines: unknown;
  readonly subtotal_minor: string;
  readonly discount_minor: string;
  readonly delivery_minor: string;
  readonly delivery_tax_minor: string;
  readonly cod_fee_minor: string;
  readonly cod_fee_tax_minor: string;
  readonly tax_minor: string;
  readonly tax_added_minor: string;
  readonly total_minor: string;
  readonly signed_qr?: string | null;
}

interface NoteRow {
  readonly id: string;
  readonly number: string;
  readonly invoice_id: string;
  readonly invoice_number: string;
  readonly order_id: string;
  readonly kind: string;
  readonly reason: string;
  readonly issued_at: Date;
  readonly currency: string;
  readonly lines: unknown;
  readonly shipping_minor: string;
  readonly total_minor: string;
  readonly tax_minor: string;
}

const text = (o: Record<string, unknown>, key: string): string => {
  const v = o[key];
  return typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'bigint' ? String(v) : '';
};
const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null) : []);

function invoiceLine(o: Record<string, unknown>): InvoiceLineView {
  return {
    titleAr: text(o, 'title_ar'),
    titleEn: text(o, 'title_en'),
    variantTitleAr: text(o, 'variant_title_ar'),
    variantTitleEn: text(o, 'variant_title_en'),
    sku: o.sku === null || o.sku === undefined ? null : text(o, 'sku'),
    quantity: Number(text(o, 'quantity')),
    unitPriceMinor: text(o, 'unit_price_minor'),
    lineTotalMinor: text(o, 'line_total_minor'),
    discountShareMinor: text(o, 'discount_share_minor'),
    taxableMinor: text(o, 'taxable_minor'),
    taxMinor: text(o, 'tax_minor'),
    rate: text(o, 'rate'),
    exempt: o.exempt === true,
  };
}

function invoiceOf(r: InvoiceRow): StoredInvoice {
  return {
    id: r.id,
    number: r.number,
    orderId: r.order_id,
    orderNumber: Number(r.order_number),
    issuedAt: r.issued_at,
    currency: r.currency,
    paymentMethod: r.payment_method,
    country: r.country,
    taxNumber: r.tax_number,
    seller: { nameAr: r.seller_name_ar, nameEn: r.seller_name_en, addressAr: r.seller_address_ar, addressEn: r.seller_address_en },
    buyer: { name: r.buyer_name, phone: r.buyer_phone, address: r.buyer_address },
    rate: r.rate,
    inclusive: r.inclusive,
    lines: records(r.lines).map(invoiceLine),
    subtotalMinor: r.subtotal_minor,
    discountMinor: r.discount_minor,
    deliveryMinor: r.delivery_minor,
    deliveryTaxMinor: r.delivery_tax_minor,
    codFeeMinor: r.cod_fee_minor,
    codFeeTaxMinor: r.cod_fee_tax_minor,
    taxMinor: r.tax_minor,
    taxAddedMinor: r.tax_added_minor,
    totalMinor: r.total_minor,
    signedQr: r.signed_qr ?? null,
  };
}

function noteLine(o: Record<string, unknown>): CreditNoteLineView {
  return { titleAr: text(o, 'title_ar'), titleEn: text(o, 'title_en'), variantTitleAr: text(o, 'variant_title_ar'), variantTitleEn: text(o, 'variant_title_en'), quantity: Number(text(o, 'quantity')), amountMinor: text(o, 'amount_minor') };
}

function noteOf(r: NoteRow): CreditNoteView {
  const kind = r.kind === 'partial' || r.kind === 'return' || r.kind === 'close' ? r.kind : undefined;
  if (kind === undefined) throw new AppError('internal', 'tax.unreadable_row', { details: { what: 'kind' } });
  return {
    id: r.id,
    number: r.number,
    invoiceId: r.invoice_id,
    invoiceNumber: r.invoice_number,
    orderId: r.order_id,
    kind,
    reason: r.reason,
    issuedAt: r.issued_at,
    currency: r.currency,
    lines: records(r.lines).map(noteLine),
    shippingMinor: r.shipping_minor,
    totalMinor: r.total_minor,
    taxMinor: r.tax_minor,
  };
}

const INVOICE_COLUMNS = sql.raw(`i.id, i.number, i.order_id, i.order_number::text AS order_number, i.issued_at, i.currency, i.payment_method, i.country, i.tax_number,
  i.seller_name_ar, i.seller_name_en, i.seller_address_ar, i.seller_address_en, i.buyer_name, i.buyer_phone, i.buyer_address, i.rate, i.inclusive, i.lines,
  i.subtotal_minor::text AS subtotal_minor, i.discount_minor::text AS discount_minor, i.delivery_minor::text AS delivery_minor, i.delivery_tax_minor::text AS delivery_tax_minor,
  i.cod_fee_minor::text AS cod_fee_minor, i.cod_fee_tax_minor::text AS cod_fee_tax_minor, i.tax_minor::text AS tax_minor, i.tax_added_minor::text AS tax_added_minor, i.total_minor::text AS total_minor,
  (SELECT s.qr FROM einvoice_submissions s WHERE s.store_id = i.store_id AND s.document_kind = 'invoice' AND s.document_id = i.id) AS signed_qr`);
const NOTE_COLUMNS = sql.raw(`c.id, c.number, c.invoice_id, v.number AS invoice_number, c.order_id, c.kind, c.reason, c.issued_at, c.currency, c.lines,
  c.shipping_minor::text AS shipping_minor, c.total_minor::text AS total_minor, c.tax_minor::text AS tax_minor`);

export function taxMethods(tx: Tx, storeId: string): TaxTx {
  return {
    async currency() {
      const r = await sql<{ currency: string }>`SELECT currency FROM current_store()`.execute(tx);
      const currency = r.rows[0]?.currency;
      if (currency === undefined) throw new AppError('internal', 'tax.store_currency_missing');
      return currency;
    },

    async settings() {
      const r = await sql<SettingsRow>`
        SELECT registered, country, tax_number, rate, prices_include_tax, tax_shipping, tax_cod_fee, seller_name_ar, seller_name_en, seller_address_ar, seller_address_en, updated_at
          FROM store_tax_settings WHERE store_id = ${storeId}`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) return undefined;
      const country: TaxCountry | null = row.country === 'SA' || row.country === 'EG' ? row.country : null;
      return {
        registered: row.registered,
        country,
        taxNumber: row.tax_number,
        rate: row.rate,
        pricesIncludeTax: row.prices_include_tax,
        taxShipping: row.tax_shipping,
        taxCodFee: row.tax_cod_fee,
        sellerNameAr: row.seller_name_ar,
        sellerNameEn: row.seller_name_en,
        sellerAddressAr: row.seller_address_ar,
        sellerAddressEn: row.seller_address_en,
        updatedAt: row.updated_at,
      };
    },

    async saveSettings(s, at) {
      await sql`
        INSERT INTO store_tax_settings (store_id, registered, country, tax_number, rate, prices_include_tax, tax_shipping, tax_cod_fee,
                                        seller_name_ar, seller_name_en, seller_address_ar, seller_address_en, updated_at)
        VALUES (${storeId}, ${s.registered}, ${s.country}, ${s.taxNumber}, ${s.rate}, ${s.pricesIncludeTax}, ${s.taxShipping}, ${s.taxCodFee},
                ${s.sellerNameAr}, ${s.sellerNameEn}, ${s.sellerAddressAr}, ${s.sellerAddressEn}, ${at}::timestamptz)
        ON CONFLICT (store_id) DO UPDATE SET
          registered = EXCLUDED.registered, country = EXCLUDED.country, tax_number = EXCLUDED.tax_number, rate = EXCLUDED.rate,
          prices_include_tax = EXCLUDED.prices_include_tax, tax_shipping = EXCLUDED.tax_shipping, tax_cod_fee = EXCLUDED.tax_cod_fee,
          seller_name_ar = EXCLUDED.seller_name_ar, seller_name_en = EXCLUDED.seller_name_en, seller_address_ar = EXCLUDED.seller_address_ar,
          seller_address_en = EXCLUDED.seller_address_en, updated_at = EXCLUDED.updated_at`.execute(tx);
    },

    async productClasses(productIds) {
      if (productIds.length === 0) return new Map();
      const r = await sql<{ product_id: string; tax_class: string }>`
        SELECT product_id, tax_class FROM product_tax_classes WHERE store_id = ${storeId} AND product_id = ANY(${[...productIds]}::uuid[])`.execute(tx);
      return new Map(r.rows.map((row): [string, TaxClass] => [row.product_id, row.tax_class === 'exempt' ? 'exempt' : 'standard']));
    },

    async setProductClass(productId, taxClass, at) {
      const found = await sql`SELECT 1 FROM catalog_products WHERE store_id = ${storeId} AND id = ${productId}::uuid`.execute(tx);
      if (found.rows.length === 0) return false;
      await sql`
        INSERT INTO product_tax_classes (store_id, product_id, tax_class, updated_at) VALUES (${storeId}, ${productId}::uuid, ${taxClass}, ${at}::timestamptz)
        ON CONFLICT (store_id, product_id) DO UPDATE SET tax_class = EXCLUDED.tax_class, updated_at = EXCLUDED.updated_at`.execute(tx);
      return true;
    },

    async invoices(before, limit) {
      const r = await sql<InvoiceRow>`
        SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.store_id = ${storeId} AND (${before?.toString() ?? null}::bigint IS NULL OR i.seq < ${before?.toString() ?? null}::bigint)
         ORDER BY i.seq DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map(invoiceOf);
    },

    async invoice(id) {
      const r = await sql<InvoiceRow>`SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.store_id = ${storeId} AND i.id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : invoiceOf(row);
    },

    async invoiceOfOrder(orderId) {
      const r = await sql<InvoiceRow>`SELECT ${INVOICE_COLUMNS} FROM invoices i WHERE i.store_id = ${storeId} AND i.order_id = ${orderId}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : invoiceOf(row);
    },

    async creditNotes(before, limit) {
      const r = await sql<NoteRow>`
        SELECT ${NOTE_COLUMNS} FROM credit_notes c JOIN invoices v ON v.store_id = c.store_id AND v.id = c.invoice_id
         WHERE c.store_id = ${storeId} AND (${before?.toString() ?? null}::bigint IS NULL OR c.seq < ${before?.toString() ?? null}::bigint)
         ORDER BY c.seq DESC LIMIT ${limit}`.execute(tx);
      return r.rows.map(noteOf);
    },

    async creditNote(id) {
      const r = await sql<NoteRow>`
        SELECT ${NOTE_COLUMNS} FROM credit_notes c JOIN invoices v ON v.store_id = c.store_id AND v.id = c.invoice_id WHERE c.store_id = ${storeId} AND c.id = ${id}::uuid`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : noteOf(row);
    },

    async creditNotesOfOrder(orderId) {
      const r = await sql<NoteRow>`
        SELECT ${NOTE_COLUMNS} FROM credit_notes c JOIN invoices v ON v.store_id = c.store_id AND v.id = c.invoice_id
         WHERE c.store_id = ${storeId} AND c.order_id = ${orderId}::uuid ORDER BY c.seq`.execute(tx);
      return r.rows.map(noteOf);
    },

    async seqOf(table, id) {
      const r = table === 'invoices'
        ? await sql<{ seq: string }>`SELECT seq::text AS seq FROM invoices WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx)
        : await sql<{ seq: string }>`SELECT seq::text AS seq FROM credit_notes WHERE store_id = ${storeId} AND id = ${id}::uuid`.execute(tx);
      const seq = r.rows[0]?.seq;
      return seq === undefined ? undefined : BigInt(seq);
    },
  };
}
