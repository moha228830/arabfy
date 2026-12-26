// What a payment app is to the framework (spec 18.4): a fixed manifest, a way to ask the provider whether the keys are good, and
// a way to make the payment provider of one store from what the framework hands it. An app is given its settings, its keys, one
// guarded door out and a clock: it never sees the database, a module's infrastructure or the disk (the gate `apps-isolation`).
import type { AppManifest, AppRuntime, VerifyOutcome } from '../modules/apps/index.ts';
import type { PaymentProvider } from '../modules/payments/index.ts';

export interface PaymentApp {
  readonly manifest: AppManifest;
  /** The provider of one store. Made for each use and thrown away: it keeps nothing. */
  create(runtime: AppRuntime): PaymentProvider;
  /** Asks the provider whether the keys are good, without moving money. */
  verify(runtime: AppRuntime): Promise<VerifyOutcome>;
}
