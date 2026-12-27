// What the tax use cases need of a database, in the module's own words. Every method runs on ONE store's transaction; none commits.
import type { CreditNoteView, InvoiceView } from '../domain/types.ts';
import type { TaxClass, TaxSettings } from '../domain/settings.ts';

/** An invoice as stored: the QR is made from it on the way out, never stored. */
export type StoredInvoice = Omit<InvoiceView, 'qr'> & {
  /** The phase-2 QR of the invoice's signed document (spec 18.9), once it is signed; the phase-1 QR is made on the way out. */
  readonly signedQr?: string | null;
};

export interface TaxTx {
  /** The store's currency (a store without a profile has none, which is a bug and not a refusal). */
  currency(): Promise<string>;
  /** The saved settings, or none for a store that never saved any. */
  settings(): Promise<(TaxSettings & { readonly updatedAt: Date }) | undefined>;
  saveSettings(settings: TaxSettings, at: Date): Promise<void>;
  /** The classes the store set (a product not in the answer is `standard`); false when the product is not the store's. */
  productClasses(productIds: readonly string[]): Promise<ReadonlyMap<string, TaxClass>>;
  setProductClass(productId: string, taxClass: TaxClass, at: Date): Promise<boolean>;
  /** Newest first; `before` is the sequence number the page starts below. */
  invoices(before: bigint | undefined, limit: number): Promise<readonly StoredInvoice[]>;
  invoice(id: string): Promise<StoredInvoice | undefined>;
  invoiceOfOrder(orderId: string): Promise<StoredInvoice | undefined>;
  creditNotes(before: bigint | undefined, limit: number): Promise<readonly CreditNoteView[]>;
  creditNote(id: string): Promise<CreditNoteView | undefined>;
  creditNotesOfOrder(orderId: string): Promise<readonly CreditNoteView[]>;
  /** The sequence number of an invoice or a credit note, for a page cursor. */
  seqOf(table: 'invoices' | 'credit_notes', id: string): Promise<bigint | undefined>;
}

export interface TaxRepository {
  inStore<T>(storeId: string, fn: (tx: TaxTx) => Promise<T>): Promise<T>;
}
