// The merchant's tax routes (spec 18.8): the settings, a product's tax class, and the invoices and credit notes (read only).
// Every one is a `store` route (another store's id is a 404 before the handler runs), and the scope declared here is the scope
// the use case demands again. The settings and the classes live under /tax; the documents under /sales beside the orders.
import { z } from 'zod';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { RoutePlugin, RouteScope } from '../../../kernel/http/routes.ts';
import { TAX_CLASSES } from '../application/shapes.ts';
import type { TaxService } from '../application/service.ts';
import { creditNoteHtml, invoiceHtml, type PrintLanguage } from './invoice-html.ts';

export type TaxApi = TaxService;

const READ_SETTINGS = { kind: 'store', scope: 'read_settings', storeParam: 'storeId' } as const;
const WRITE_SETTINGS = { kind: 'store', scope: 'write_settings', storeParam: 'storeId' } as const;
const READ_PRODUCTS = { kind: 'store', scope: 'read_products', storeParam: 'storeId' } as const;
const WRITE_PRODUCTS = { kind: 'store', scope: 'write_products', storeParam: 'storeId' } as const;
const READ_ORDERS = { kind: 'store', scope: 'read_orders', storeParam: 'storeId' } as const;
const STORE = '/v1/stores/:storeId';

const ID = z.string().max(64);
const TEXT = z.string().max(300);
const SETTINGS = z.strictObject({
  registered: z.boolean(),
  country: z.enum(['SA', 'EG']).nullable().optional(),
  taxNumber: z.string().max(20),
  rate: z.string().max(8),
  pricesIncludeTax: z.boolean(),
  taxShipping: z.boolean(),
  taxCodFee: z.boolean(),
  sellerNameAr: TEXT,
  sellerNameEn: TEXT,
  sellerAddressAr: TEXT,
  sellerAddressEn: TEXT,
});
const PRODUCT_CLASSES = z.object({ ids: z.string().max(4000).optional() });
const CLASS = z.strictObject({ taxClass: z.enum(TAX_CLASSES) });
const PAGE = z.object({ limit: z.coerce.number().int().optional(), cursor: z.string().max(40).optional() });
const PRINT = z.object({ lang: z.enum(['ar', 'en']).optional() });

export function taxRoutes({ tax }: { readonly tax: TaxApi }): RoutePlugin {
  return (routes: RouteScope) => {
    routes.get(`${STORE}/tax/settings`, READ_SETTINGS, ({ actor }) => tax.settings(actor));
    routes.put(`${STORE}/tax/settings`, WRITE_SETTINGS, ({ actor, request }) => {
      const body = parseInput(SETTINGS, request.body);
      return tax.saveSettings(actor, { ...body, country: body.country ?? null });
    });
    routes.get(`${STORE}/tax/product-classes`, READ_PRODUCTS, ({ actor, request }) => {
      const ids = (parseInput(PRODUCT_CLASSES, request.query).ids ?? '').split(',').filter((id) => id !== '').slice(0, 100);
      return tax.productClasses(actor, ids);
    });
    routes.put(`${STORE}/tax/product-classes/:productId`, WRITE_PRODUCTS, ({ actor, request }) =>
      tax.setProductClass(actor, parseInput(z.object({ productId: ID }), request.params).productId, parseInput(CLASS, request.body).taxClass));

    routes.get(`${STORE}/sales/invoices`, READ_ORDERS, ({ actor, request }) => tax.listInvoices(actor, parseInput(PAGE, request.query)));
    routes.get(`${STORE}/sales/invoices/:invoiceId`, READ_ORDERS, ({ actor, request }) => tax.getInvoice(actor, parseInput(z.object({ invoiceId: ID }), request.params).invoiceId));
    routes.get(`${STORE}/sales/invoices/:invoiceId/print`, READ_ORDERS, async ({ actor, request, reply }) => {
      const lang: PrintLanguage = parseInput(PRINT, request.query).lang ?? 'ar';
      const invoice = await tax.getInvoice(actor, parseInput(z.object({ invoiceId: ID }), request.params).invoiceId);
      return reply.type('text/html; charset=utf-8').header('cache-control', 'private, no-store').send(invoiceHtml(invoice, lang));
    });
    routes.get(`${STORE}/sales/credit-notes`, READ_ORDERS, ({ actor, request }) => tax.listCreditNotes(actor, parseInput(PAGE, request.query)));
    routes.get(`${STORE}/sales/credit-notes/:noteId`, READ_ORDERS, ({ actor, request }) => tax.getCreditNote(actor, parseInput(z.object({ noteId: ID }), request.params).noteId));
    routes.get(`${STORE}/sales/credit-notes/:noteId/print`, READ_ORDERS, async ({ actor, request, reply }) => {
      const lang: PrintLanguage = parseInput(PRINT, request.query).lang ?? 'ar';
      const note = await tax.getCreditNote(actor, parseInput(z.object({ noteId: ID }), request.params).noteId);
      return reply.type('text/html; charset=utf-8').header('cache-control', 'private, no-store').send(creditNoteHtml(note, lang));
    });
    routes.get(`${STORE}/sales/orders/:orderId/documents`, READ_ORDERS, ({ actor, request }) => tax.documentsOfOrder(actor, parseInput(z.object({ orderId: ID }), request.params).orderId));
  };
}
