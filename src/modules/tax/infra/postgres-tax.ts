// TaxRepository on Postgres through the kernel's withStore (the app role, row level security on, one transaction).
import type { Database } from '../../../kernel/db/index.ts';
import type { TaxRepository } from '../application/ports.ts';
import { taxMethods } from './tax-sql.ts';

export function createPostgresTax(db: Database): TaxRepository {
  return { inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(taxMethods(tx, storeId))) };
}
