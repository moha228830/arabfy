// What the tax module shows (spec 18.8): amounts are minor units as text, times are dates.
import type { TaxClass, TaxSettings } from './settings.ts';

export interface TaxSettingsView extends TaxSettings {
  /** The store's currency: tax is charged in riyals and pounds only. */
  readonly currency: string;
  /** Whether the currency can be registered at all. */
  readonly supported: boolean;
  readonly updatedAt: Date | null;
}

export interface InvoiceLineView {
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly sku: string | null;
  readonly quantity: number;
  readonly unitPriceMinor: string;
  readonly lineTotalMinor: string;
  readonly discountShareMinor: string;
  readonly taxableMinor: string;
  readonly taxMinor: string;
  readonly rate: string;
  readonly exempt: boolean;
}

export interface InvoiceView {
  readonly id: string;
  readonly number: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly issuedAt: Date;
  readonly currency: string;
  readonly paymentMethod: string;
  readonly country: string;
  readonly taxNumber: string;
  readonly seller: { readonly nameAr: string; readonly nameEn: string; readonly addressAr: string; readonly addressEn: string };
  readonly buyer: { readonly name: string; readonly phone: string; readonly address: string };
  readonly rate: string;
  readonly inclusive: boolean;
  readonly lines: readonly InvoiceLineView[];
  readonly subtotalMinor: string;
  readonly discountMinor: string;
  readonly deliveryMinor: string;
  readonly deliveryTaxMinor: string;
  readonly codFeeMinor: string;
  readonly codFeeTaxMinor: string;
  readonly taxMinor: string;
  readonly taxAddedMinor: string;
  readonly totalMinor: string;
  /** The Saudi phase-1 QR: the TLV record in base64 and the code drawn as one SVG; null for Egypt. */
  readonly qr: { readonly payload: string; readonly svg: string } | null;
}

export interface CreditNoteLineView {
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantTitleAr: string;
  readonly variantTitleEn: string;
  readonly quantity: number;
  readonly amountMinor: string;
}

export interface CreditNoteView {
  readonly id: string;
  readonly number: string;
  readonly invoiceId: string;
  readonly invoiceNumber: string;
  readonly orderId: string;
  readonly kind: 'partial' | 'return' | 'close';
  readonly reason: string;
  readonly issuedAt: Date;
  readonly currency: string;
  readonly lines: readonly CreditNoteLineView[];
  readonly shippingMinor: string;
  readonly totalMinor: string;
  readonly taxMinor: string;
}

export interface Page<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

export interface OrderDocuments {
  readonly invoice: InvoiceView | null;
  readonly creditNotes: readonly CreditNoteView[];
}

export type { TaxClass };
