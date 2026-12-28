// The tax and e-invoicing features (spec 18.8, 18.9): the tax module on Postgres, its routes and the words of its refusals; and the e-invoicing module
// (the merchant's unit and documents, the signing and the sending) over the tax invoice apps. The tax of an order, its invoice and its
// credit notes are made by pricing and by the database; this is the merchant's side.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { createEinvoiceService, type EinvoiceService } from '../modules/einvoice/index.ts';
import { EINVOICE_MESSAGES } from '../modules/einvoice/http/messages.ts';
import { einvoiceRoutes } from '../modules/einvoice/http/einvoice-routes.ts';
import { createPostgresEinvoice } from '../modules/einvoice/infra/postgres-einvoice.ts';
import { createDocumentSource, createTaxService, type TaxService } from '../modules/tax/index.ts';
import { TAX_MESSAGES } from '../modules/tax/http/messages.ts';
import { taxRoutes } from '../modules/tax/http/tax-routes.ts';
import { createPostgresTax } from '../modules/tax/infra/postgres-tax.ts';
import type { AppsComposition } from './apps.ts';
import type { Feature } from './feature.ts';

export interface TaxComposition {
  readonly tax: TaxService;
  /** Absent when no apps are composed (a rig that tests the tax module alone). */
  readonly einvoice: EinvoiceService | undefined;
  /** Tax, and e-invoicing with its signing and sending jobs when apps are composed. */
  readonly features: readonly Feature[];
}

const APP_ID = 'zatca';

export function composeTax(input: { readonly db: Database; readonly clock: Clock; readonly apps?: AppsComposition | undefined }): TaxComposition {
  const taxRepository = createPostgresTax(input.db);
  const tax = createTaxService({ repository: taxRepository, clock: input.clock });
  const taxFeature: Feature = { id: 'tax', routes: [taxRoutes({ tax })], messages: TAX_MESSAGES };
  if (input.apps === undefined) return { tax, einvoice: undefined, features: [taxFeature] };
  const { apps } = input.apps;
  const source = createDocumentSource({ repository: taxRepository });
  const einvoice = createEinvoiceService({
    repository: createPostgresEinvoice(input.db),
    invoicers: input.apps.invoicers,
    documents: { read: (storeId, kind, id) => (kind === 'debit_note' ? Promise.resolve(undefined) : source.read(storeId, kind, id)) },
    // The merchant's own steps of the apps framework: the app is installed, given the keys it made, and turned on, as the merchant would.
    apps: () => ({
      async ensureInstalled(actor) {
        if ((await apps.get(actor, APP_ID)).state === 'not_installed') await apps.install(actor, APP_ID);
      },
      async keep(actor, secrets) {
        await apps.keep(actor, APP_ID, secrets);
      },
      async enable(actor) {
        const state = (await apps.get(actor, APP_ID)).state;
        if (state !== 'enabled') await apps.enable(actor, APP_ID);
      },
    }),
    clock: input.clock,
  });
  input.apps.bindEinvoice(einvoice);
  const einvoiceFeature: Feature = {
    id: 'einvoice',
    routes: [einvoiceRoutes({ einvoice })],
    messages: EINVOICE_MESSAGES,
    jobs: [
      { name: 'einvoice_sign', run: () => einvoice.signDue(), every: 'einvoiceMs' },
      { name: 'einvoice_report', run: () => einvoice.reportDue(), every: 'einvoiceMs' },
    ],
  };
  return { tax, einvoice, features: [taxFeature, einvoiceFeature] };
}
