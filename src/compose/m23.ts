// Milestone 23 put together (spec 18.6): the customers module on Postgres, its routes and the words of its refusals.
// The customer itself is made by the database when an order is inserted (migration 0080); this is only the merchant's side.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { createCustomersService, type CustomersService } from '../modules/customers/index.ts';
import { customersRoutes } from '../modules/customers/http/customers-routes.ts';
import { CUSTOMERS_MESSAGES } from '../modules/customers/http/messages.ts';
import { createPostgresCustomers } from '../modules/customers/infra/postgres-customers.ts';

export interface M23Composition {
  readonly customers: CustomersService;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

export function composeM23(input: { readonly db: Database; readonly clock: Clock }): M23Composition {
  const customers = createCustomersService({ repository: createPostgresCustomers(input.db), clock: input.clock });
  return { customers, plugins: [customersRoutes({ customers })], messages: CUSTOMERS_MESSAGES };
}
