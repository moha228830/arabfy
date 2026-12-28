// The customers feature (spec 18.6): the customers module on Postgres, its routes and the words of its refusals.
// The customer itself is made by the database when an order is inserted (migration 0080); this is only the merchant's side.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { createCustomersService, type CustomersService } from '../modules/customers/index.ts';
import { customersRoutes } from '../modules/customers/http/customers-routes.ts';
import { CUSTOMERS_MESSAGES } from '../modules/customers/http/messages.ts';
import { createPostgresCustomers } from '../modules/customers/infra/postgres-customers.ts';
import type { Feature } from './feature.ts';

export interface CustomersComposition {
  readonly customers: CustomersService;
  readonly feature: Feature;
}

export function composeCustomers(input: { readonly db: Database; readonly clock: Clock }): CustomersComposition {
  const customers = createCustomersService({ repository: createPostgresCustomers(input.db), clock: input.clock });
  return { customers, feature: { id: 'customers', routes: [customersRoutes({ customers })], messages: CUSTOMERS_MESSAGES } };
}
