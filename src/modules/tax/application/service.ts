// The tax module's use cases (spec 18.8), wired to one repository and one clock. The panel's routes call these.
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { qrPayload, decimalText } from '../domain/qr.ts';
import { LARGEST_VERSION, qrSvg } from '../domain/qr-matrix.ts';
import { checkSettings, countryOf, defaultSettings, type TaxClass, type TaxSettings } from '../domain/settings.ts';
import type { CreditNoteView, InvoiceView, OrderDocuments, Page, TaxSettingsView } from '../domain/types.ts';
import type { StoredInvoice, TaxRepository, TaxTx } from './ports.ts';

export interface TaxDeps {
  readonly repository: TaxRepository;
  readonly clock?: Clock;
}

export interface TaxService {
  settings(actor: Actor | undefined): Promise<TaxSettingsView>;
  saveSettings(actor: Actor | undefined, input: TaxSettings): Promise<TaxSettingsView>;
  productClasses(actor: Actor | undefined, productIds: readonly string[]): Promise<Readonly<Record<string, TaxClass>>>;
  setProductClass(actor: Actor | undefined, productId: string, taxClass: TaxClass): Promise<{ readonly productId: string; readonly taxClass: TaxClass }>;
  listInvoices(actor: Actor | undefined, input: { readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<Page<InvoiceView>>;
  getInvoice(actor: Actor | undefined, id: string): Promise<InvoiceView>;
  listCreditNotes(actor: Actor | undefined, input: { readonly limit?: number | undefined; readonly cursor?: string | undefined }): Promise<Page<CreditNoteView>>;
  getCreditNote(actor: Actor | undefined, id: string): Promise<CreditNoteView>;
  documentsOfOrder(actor: Actor | undefined, orderId: string): Promise<OrderDocuments>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DEFAULT_PAGE = 50;
const MAX_PAGE = 200;
const CURSOR = /^[0-9]{1,18}$/u;

function known(id: string, code: string): string {
  if (!UUID.test(id)) throw new AppError('not_found', code);
  return id.toLowerCase();
}

function pageSize(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_PAGE;
  if (!Number.isInteger(limit) || limit < 1) throw new AppError('invalid', 'tax.limit_invalid');
  return Math.min(limit, MAX_PAGE);
}

function cursorOf(cursor: string | undefined): bigint | undefined {
  if (cursor === undefined) return undefined;
  if (!CURSOR.test(cursor)) throw new AppError('invalid', 'tax.cursor_invalid');
  return BigInt(cursor);
}

/** The QR of a Saudi invoice, made from the invoice's own frozen fields; Egypt's has none. */
export function withQr(stored: StoredInvoice): InvoiceView {
  const { signedQr, ...invoice } = stored;
  if (invoice.country !== 'SA') return { ...invoice, qr: null };
  // Once the document is signed the QR is the signed one (tags 1 to 9, phase 2): the one ZATCA holds.
  if (signedQr !== undefined && signedQr !== null) return { ...invoice, qr: { payload: signedQr, svg: qrSvg(signedQr, 160, LARGEST_VERSION) } };
  const payload = qrPayload({
    sellerName: invoice.seller.nameAr,
    taxNumber: invoice.taxNumber,
    issuedAt: invoice.issuedAt,
    totalWithTax: decimalText(BigInt(invoice.totalMinor)),
    taxTotal: decimalText(BigInt(invoice.taxMinor)),
  });
  return { ...invoice, qr: { payload, svg: qrSvg(payload) } };
}

async function viewOf(tx: TaxTx): Promise<TaxSettingsView> {
  const currency = await tx.currency();
  const saved = await tx.settings();
  return { ...(saved ?? defaultSettings(currency)), currency, supported: isCurrencyCode(currency) && countryOf(currency) !== null, updatedAt: saved?.updatedAt ?? null };
}

export function createTaxService(deps: TaxDeps): TaxService {
  const clock = deps.clock ?? systemClock;
  async function asActor<T>(actor: Actor | undefined, scope: Scope, fn: (tx: TaxTx, who: Actor, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return deps.repository.inStore(checked.storeId, (tx) => fn(tx, checked, clock.now()));
  }

  return {
    settings: (actor) => asActor(actor, 'read_settings', (tx) => viewOf(tx)),

    saveSettings: (actor, input) =>
      asActor(actor, 'write_settings', async (tx, _who, at) => {
        const currency = await tx.currency();
        const settings = checkSettings(currency, { ...input, country: input.registered ? countryOf(currency) : (input.country ?? countryOf(currency)) });
        await tx.saveSettings(settings, at);
        return viewOf(tx);
      }),

    productClasses: (actor, productIds) =>
      asActor(actor, 'read_products', async (tx) => {
        const ids = productIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase());
        const set = await tx.productClasses(ids);
        return Object.fromEntries(ids.map((id) => [id, set.get(id) ?? 'standard']));
      }),

    setProductClass: (actor, productId, taxClass) =>
      asActor(actor, 'write_products', async (tx, _who, at) => {
        const id = known(productId, 'catalog.product_not_found');
        if (!(await tx.setProductClass(id, taxClass, at))) throw new AppError('not_found', 'catalog.product_not_found');
        return { productId: id, taxClass };
      }),

    listInvoices: (actor, input) =>
      asActor(actor, 'read_orders', async (tx) => {
        const limit = pageSize(input.limit);
        const rows = await tx.invoices(cursorOf(input.cursor), limit + 1);
        const items = rows.slice(0, limit).map(withQr);
        const last = rows.length > limit ? rows[limit - 1] : undefined;
        return { items, nextCursor: last === undefined ? null : (await tx.seqOf('invoices', last.id))?.toString() ?? null };
      }),

    getInvoice: (actor, id) =>
      asActor(actor, 'read_orders', async (tx) => {
        const found = await tx.invoice(known(id, 'tax.invoice_not_found'));
        if (found === undefined) throw new AppError('not_found', 'tax.invoice_not_found');
        return withQr(found);
      }),

    listCreditNotes: (actor, input) =>
      asActor(actor, 'read_orders', async (tx) => {
        const limit = pageSize(input.limit);
        const rows = await tx.creditNotes(cursorOf(input.cursor), limit + 1);
        const items = rows.slice(0, limit);
        const last = rows.length > limit ? rows[limit - 1] : undefined;
        return { items, nextCursor: last === undefined ? null : (await tx.seqOf('credit_notes', last.id))?.toString() ?? null };
      }),

    getCreditNote: (actor, id) =>
      asActor(actor, 'read_orders', async (tx) => {
        const found = await tx.creditNote(known(id, 'tax.credit_note_not_found'));
        if (found === undefined) throw new AppError('not_found', 'tax.credit_note_not_found');
        return found;
      }),

    documentsOfOrder: (actor, orderId) =>
      asActor(actor, 'read_orders', async (tx) => {
        const id = known(orderId, 'orders.not_found');
        const invoice = await tx.invoiceOfOrder(id);
        return { invoice: invoice === undefined ? null : withQr(invoice), creditNotes: await tx.creditNotesOfOrder(id) };
      }),
  };
}

/**
 * For the e-invoicing worker (spec 18.9): an invoice, or a credit note with the invoice it corrects, exactly as they were issued. There is no
 * actor: the worker acts for no one, and only for a store it already holds a document of.
 */
export function createDocumentSource(deps: { readonly repository: TaxRepository }): {
  read(storeId: string, kind: 'invoice' | 'credit_note', id: string): Promise<{ readonly invoice: InvoiceView; readonly note: CreditNoteView | undefined } | undefined>;
} {
  return {
    read: (storeId, kind, id) =>
      deps.repository.inStore(storeId, async (tx) => {
        if (kind === 'invoice') {
          const invoice = await tx.invoice(id);
          return invoice === undefined ? undefined : { invoice: { ...invoice, qr: null }, note: undefined };
        }
        const note = await tx.creditNote(id);
        const invoice = note === undefined ? undefined : await tx.invoice(note.invoiceId);
        return note === undefined || invoice === undefined ? undefined : { invoice: { ...invoice, qr: null }, note };
      }),
  };
}
