// CustomersRepository on Postgres through the kernel's withStore (the app role, row level security on, one transaction).
import type { Database } from '../../../kernel/db/index.ts';
import type { CustomersRepository } from '../application/ports.ts';
import { customersMethods } from './customers-sql.ts';
import { translate } from './errors.ts';

export function createPostgresCustomers(db: Database): CustomersRepository {
  return {
    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) => fn(customersMethods(tx, storeId)));
      } catch (error) {
        throw translate(error);
      }
    },
  };
}
