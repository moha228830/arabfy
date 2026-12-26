// Milestone 24 put together (spec 18.8): the tax module on Postgres, its routes and the words of its refusals. The tax of an
// order, its invoice and its credit notes are made by pricing and by the database; this is the merchant's side.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { createTaxService, type TaxService } from '../modules/tax/index.ts';
import { TAX_MESSAGES } from '../modules/tax/http/messages.ts';
import { taxRoutes } from '../modules/tax/http/tax-routes.ts';
import { createPostgresTax } from '../modules/tax/infra/postgres-tax.ts';

export interface M24Composition {
  readonly tax: TaxService;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

export function composeM24(input: { readonly db: Database; readonly clock: Clock }): M24Composition {
  const tax = createTaxService({ repository: createPostgresTax(input.db), clock: input.clock });
  return { tax, plugins: [taxRoutes({ tax })], messages: TAX_MESSAGES };
}
