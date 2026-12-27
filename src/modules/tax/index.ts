// The tax module's public surface (spec 18.8): the arithmetic, the settings rules, and the invoice and credit note use cases.
export { computeTax, creditTaxMinor, divideHalfUp, rateHundredths, spread, taxOn } from './domain/calc.ts';
export type { TaxInput, TaxLineInput, TaxLineResult, TaxResult, TaxTerms } from './domain/calc.ts';
export { TAX_CLASSES, TAX_COUNTRIES, checkSettings, countryOf, defaultSettings, setupOf, termsOf, validTaxNumber } from './domain/settings.ts';
export type { Seller, TaxClass, TaxCountry, TaxSettings, TaxSetup } from './domain/settings.ts';
export { taxOfCart } from './domain/quote-tax.ts';
export type { CartForTax, QuoteTax } from './domain/quote-tax.ts';
export { decimalText, qrPayload, readPayload, tlvBytes } from './domain/qr.ts';
export type { QrFields } from './domain/qr.ts';
export { encodeQr, qrSvg } from './domain/qr-matrix.ts';
export { createDocumentSource, createTaxService, withQr } from './application/service.ts';
export type { TaxDeps, TaxService } from './application/service.ts';
export type { TaxRepository, TaxTx } from './application/ports.ts';
export type { CreditNoteView, InvoiceLineView, InvoiceView, OrderDocuments, TaxSettingsView } from './domain/types.ts';
