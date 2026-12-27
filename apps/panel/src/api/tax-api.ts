// The tax calls of the panel (spec 18.8): the store's tax settings, a product's tax class, and the invoices and credit notes
// (read only). `download` is the panel's authenticated fetch; the printable page of a document comes through it, as text.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';
import type { Download } from './plan-api.ts';

const MONEY = z.string();

export const TaxSettings = z.object({
  registered: z.boolean(),
  country: z.string().nullable(),
  taxNumber: z.string(),
  rate: z.string(),
  pricesIncludeTax: z.boolean(),
  taxShipping: z.boolean(),
  taxCodFee: z.boolean(),
  sellerNameAr: z.string(),
  sellerNameEn: z.string(),
  sellerAddressAr: z.string(),
  sellerAddressEn: z.string(),
  currency: z.string(),
  supported: z.boolean(),
});
export type TaxSettings = z.infer<typeof TaxSettings>;
export type TaxSettingsBody = Omit<TaxSettings, 'currency' | 'supported' | 'country'>;

export const Invoice = z.object({
  id: z.string(),
  number: z.string(),
  orderId: z.string(),
  orderNumber: z.number(),
  issuedAt: z.string(),
  currency: z.string(),
  totalMinor: MONEY,
  taxMinor: MONEY,
  buyer: z.object({ name: z.string() }),
});
export type Invoice = z.infer<typeof Invoice>;

export const CreditNote = z.object({
  id: z.string(),
  number: z.string(),
  invoiceId: z.string(),
  invoiceNumber: z.string(),
  orderId: z.string(),
  kind: z.string(),
  issuedAt: z.string(),
  currency: z.string(),
  totalMinor: MONEY,
  taxMinor: MONEY,
});
export type CreditNote = z.infer<typeof CreditNote>;

const Page = <T extends z.ZodType>(item: T) => z.object({ items: z.array(item), nextCursor: z.string().nullable() });
const Documents = z.object({ invoice: Invoice.nullable(), creditNotes: z.array(CreditNote) });
export type OrderDocuments = z.infer<typeof Documents>;
const Classes = z.record(z.string(), z.enum(['standard', 'exempt']));
export type TaxClass = 'standard' | 'exempt';

export interface TaxApi {
  settings(storeId: string): Promise<TaxSettings>;
  saveSettings(storeId: string, body: TaxSettingsBody & { readonly country: string | null }): Promise<TaxSettings>;
  productClass(storeId: string, productId: string): Promise<TaxClass>;
  setProductClass(storeId: string, productId: string, taxClass: TaxClass): Promise<void>;
  invoices(storeId: string, cursor?: string): Promise<z.infer<ReturnType<typeof Page<typeof Invoice>>>>;
  creditNotes(storeId: string, cursor?: string): Promise<z.infer<ReturnType<typeof Page<typeof CreditNote>>>>;
  documentsOfOrder(storeId: string, orderId: string): Promise<OrderDocuments>;
  /** The printable page of an invoice or a credit note, as the server draws it. */
  printed(storeId: string, kind: 'invoices' | 'credit-notes', id: string, lang: 'ar' | 'en'): ReturnType<Download>;
}

const store = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}`;
const e = encodeURIComponent;
const from = (cursor: string | undefined): string => (cursor === undefined ? '' : `?cursor=${e(cursor)}`);

export function createTaxApi(http: Http, download: Download): TaxApi {
  return {
    settings: (storeId) => http.json('GET', `${store(storeId)}/tax/settings`, { schema: TaxSettings }),
    saveSettings: (storeId, body) => http.json('PUT', `${store(storeId)}/tax/settings`, { body, schema: TaxSettings }),
    productClass: async (storeId, productId) => (await http.json('GET', `${store(storeId)}/tax/product-classes?ids=${e(productId)}`, { schema: Classes }))[productId] ?? 'standard',
    setProductClass: async (storeId, productId, taxClass) => {
      await http.json('PUT', `${store(storeId)}/tax/product-classes/${e(productId)}`, { body: { taxClass }, schema: z.object({ productId: z.string(), taxClass: z.string() }) });
    },
    invoices: (storeId, cursor) => http.json('GET', `${store(storeId)}/sales/invoices${from(cursor)}`, { schema: Page(Invoice) }),
    creditNotes: (storeId, cursor) => http.json('GET', `${store(storeId)}/sales/credit-notes${from(cursor)}`, { schema: Page(CreditNote) }),
    documentsOfOrder: (storeId, orderId) => http.json('GET', `${store(storeId)}/sales/orders/${e(orderId)}/documents`, { schema: Documents }),
    printed: (storeId, kind, id, lang) => download(`${store(storeId)}/sales/${kind}/${e(id)}/print?lang=${lang}`),
  };
}
