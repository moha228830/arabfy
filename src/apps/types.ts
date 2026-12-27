// What a payment app is to the framework (spec 18.4): a fixed manifest, a way to ask the provider whether the keys are good, and
// a way to make the payment provider of one store from what the framework hands it. An app is given its settings, its keys, one
// guarded door out and a clock: it never sees the database, a module's infrastructure or the disk (the gate `apps-isolation`).
import type { AppManifest, AppRuntime, VerifyOutcome } from '../modules/apps/index.ts';
import type { TaxInvoicer } from '../modules/einvoice/index.ts';
import type { Carrier } from '../modules/orders/index.ts';
import type { PaymentProvider } from '../modules/payments/index.ts';

export interface PaymentApp {
  readonly manifest: AppManifest;
  /** The provider of one store. Made for each use and thrown away: it keeps nothing. */
  create(runtime: AppRuntime): PaymentProvider;
  /** Asks the provider whether the keys are good, without moving money. */
  verify(runtime: AppRuntime): Promise<VerifyOutcome>;
}

/** What a carrier app is to the framework (spec 18.7): the same shape as a payment app, with a carrier in place of the provider. */
export interface ShippingApp {
  readonly manifest: AppManifest;
  /** The carrier of one store. Made for each use and thrown away: it keeps nothing. */
  create(runtime: AppRuntime): Carrier;
  /** Asks the carrier whether the keys are good, without making a waybill. */
  verify(runtime: AppRuntime): Promise<VerifyOutcome>;
}

/** What a tax invoice app is to the framework (spec 18.9): the same shape, with the invoicer that signs and reports in place of the provider. */
export interface TaxInvoiceApp {
  readonly manifest: AppManifest;
  /** The invoicer of one store. Made for each use and thrown away: it keeps nothing. */
  create(runtime: AppRuntime): TaxInvoicer;
  /** Asks whether the app holds what it needs to sign and report. */
  verify(runtime: AppRuntime): Promise<VerifyOutcome>;
}
