// What a payment app is to the framework (spec 18.4): a fixed manifest, a way to ask the provider whether the keys are good, and
// a way to make the payment provider of one store from what the framework hands it. An app is given its settings, its keys, one
// guarded door out and a clock: it never sees the database, a module's infrastructure or the disk (the gate `apps-isolation`).
import type { AppManifest, AppRuntime, InboundMessage, RawInbound, VerifyOutcome } from '../modules/apps/index.ts';
import type { MessageSender } from '../modules/notifications/index.ts';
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

/** What a tracking (pixel) app is to the framework (spec 18.16): an ID the merchant gives, and the addresses its browser loader needs opened in that store's content security policy. It runs no code of ours on a server except Meta's server event. */
export interface TrackingApp {
  readonly manifest: AppManifest;
  /** The name of the loader inside the platform's pixel script. */
  readonly loader: 'meta' | 'tiktok' | 'snap' | 'google';
  /** The settings key that holds the ID. */
  readonly idField: string;
  /** The sources to add to the store page's policy for the given ID, per directive. Documented provider hosts only. */
  csp(id: string): PolicyHosts;
}

export interface PolicyHosts {
  readonly script: readonly string[];
  readonly connect: readonly string[];
  readonly img: readonly string[];
  readonly frame: readonly string[];
}

/** What a messaging app is to the framework (spec 18.16): it sends the merchant's template messages and reads the replies. */
export interface NotificationApp {
  readonly manifest: AppManifest;
  verify(runtime: AppRuntime): Promise<VerifyOutcome>;
  /** The sender of one store. Made for each use and thrown away: it keeps nothing. */
  sender(runtime: AppRuntime): MessageSender;
  /** Every message of one signed notification; throws for a bad signature. */
  read(runtime: AppRuntime, raw: RawInbound): readonly InboundMessage[];
  /** The text to answer a subscription check with; undefined when the check is not right. */
  challenge(runtime: AppRuntime, query: Readonly<Record<string, string>>): string | undefined;
}
