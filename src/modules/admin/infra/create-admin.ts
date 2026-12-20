// The admin module on Postgres. The composition root builds this once, with the identity and stores
// services it asks (they are other modules': it takes their public surface and nothing deeper).
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database } from '../../../kernel/db/index.ts';
import { createUuidV7Generator } from '../../../kernel/ids.ts';
import { createAdmin, type Admin } from '../application/service.ts';
import type { AdminIdentity, AdminStores } from '../application/context.ts';
import { createPostgresEntries } from './postgres-entries.ts';
import { createPostgresReader } from './postgres-reader.ts';
import { createAdminStore } from './tx-admin.ts';

export interface PostgresAdminDeps {
  readonly db: Database;
  readonly identity: AdminIdentity;
  readonly stores: AdminStores;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly issuer?: string;
}

export function createPostgresAdmin(deps: PostgresAdminDeps): Admin {
  const clock = deps.clock ?? systemClock;
  return createAdmin({
    store: createAdminStore(deps.db),
    entries: createPostgresEntries(deps.db),
    reader: createPostgresReader(deps.db),
    identity: deps.identity,
    stores: deps.stores,
    clock,
    newId: createUuidV7Generator(clock),
    ...(deps.random === undefined ? {} : { random: deps.random }),
    ...(deps.issuer === undefined ? {} : { issuer: deps.issuer }),
  });
}
