// The identity tables are PLATFORM tables: an account exists before any store
// does, so there is no store to scope a transaction to. The kernel opens an
// arabfy_app transaction only through withStore, and these tables have no row
// level security, so the transaction is opened under a reserved all-zero scope.
// It names no real store (stores.id is never nil), so a tenant table touched by
// mistake from here would match no row at all.
import type { Database } from '../../../kernel/db/index.ts';
import type { Keyring } from '../../../kernel/secrets/index.ts';
import type { IdentityStore } from '../application/ports.ts';
import { mfaStatements } from './mfa-sql.ts';
import { accountStatements } from './tx-accounts.ts';
import { platformStatements } from './tx-platform.ts';

export const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

export function createPostgresIdentityStore(db: Pick<Database, 'withStore'>, keyring?: Keyring): IdentityStore {
  return {
    transaction: (work) =>
      db.withStore(PLATFORM_SCOPE, (tx) => work({ ...accountStatements(tx), ...platformStatements(tx) })),
    mfa: (work) => db.withStore(PLATFORM_SCOPE, (tx) => work(mfaStatements(tx, keyring))),
  };
}
