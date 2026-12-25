// CatalogRepository on Postgres through the kernel's withStore (the app role,
// row level security on, one transaction). The rules themselves (the SKU, the
// cap of 100, the redirect of an old handle, stock never below zero, the lock
// order) are the database's, in migration 0011; this file says which statement
// to run and turns the database's refusals into the module's errors.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import { appendEvent } from '../../../kernel/events/append.ts';
import type { CatalogRepository } from '../application/ports.ts';
import { addonMethods } from './addons-sql.ts';
import { collectionMethods } from './collections-sql.ts';
import { draftMethods } from './drafts-sql.ts';
import { translate } from './errors.ts';
import { fieldMethods } from './fields-sql.ts';
import { historyMethods } from './history-sql.ts';
import { imageMethods } from './images-sql.ts';
import { optionMethods } from './options-sql.ts';
import { productMethods } from './products-sql.ts';
import { stockMethods } from './stock-sql.ts';

export function createPostgresCatalog(db: Database, clock: Clock = systemClock): CatalogRepository {
  return {
    async inStore(storeId, fn) {
      try {
        return await db.withStore(storeId, (tx) =>
          fn({
            ...productMethods(tx, storeId),
            ...collectionMethods(tx, storeId),
            ...draftMethods(tx, storeId),
            ...imageMethods(tx, storeId),
            ...optionMethods(tx, storeId),
            ...stockMethods(tx, storeId),
            ...addonMethods(tx, storeId),
            ...fieldMethods(tx, storeId),
            ...historyMethods(tx, storeId),
            async announce(event) {
              await appendEvent(tx, event, clock);
            },
          }),
        );
      } catch (error) {
        throw translate(error);
      }
    },
  };
}
