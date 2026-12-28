// The admin module on Postgres. The composition root builds this once, with the identity and stores
// services it asks (they are other modules': it takes their public surface and nothing deeper).
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { SetPlatformDailyLimit } from '../../studio/index.ts';
import type { Keyring } from '../../../kernel/secrets/index.ts';
import { createUuidV7Generator } from '../../../kernel/ids.ts';
import { createAdmin, type Admin } from '../application/service.ts';
import type { AdminIdentity, AdminPlans, AdminStores } from '../application/context.ts';
import { createPostgresEntries } from './postgres-entries.ts';
import { createPostgresAuditRead } from './postgres-audit-read.ts';
import { createPostgresPlatformMetrics } from './postgres-platform-metrics.ts';
import { createPostgresReader } from './postgres-reader.ts';
import { createAdminStore } from './tx-admin.ts';

export interface PostgresAdminDeps {
  readonly db: Database;
  readonly identity: AdminIdentity;
  readonly stores: AdminStores;
  readonly plans: AdminPlans;
  /** The studio's write of the daily AI cut-off, on the admin's transaction. */
  readonly setPlatformDailyLimit: SetPlatformDailyLimit<Tx>;
  /** The daily AI cut-off the server is configured with, in micro-dollars, while no admin has set one. */
  readonly defaultDailyCapMicroUsd?: bigint;
  /** Seals the second-step secrets (SEC-16). Without it an admin can neither enrol nor sign in. */
  readonly secrets?: Keyring | undefined;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly issuer?: string;
}

export function createPostgresAdmin(deps: PostgresAdminDeps): Admin {
  const clock = deps.clock ?? systemClock;
  return createAdmin({
    store: createAdminStore(deps.db, deps.setPlatformDailyLimit, deps.secrets),
    entries: createPostgresEntries(deps.db),
    reader: { ...createPostgresReader(deps.db), ...createPostgresAuditRead(deps.db), ...createPostgresPlatformMetrics(deps.db) },
    identity: deps.identity,
    stores: deps.stores,
    plans: deps.plans,
    ...(deps.defaultDailyCapMicroUsd === undefined ? {} : { defaultDailyCapMicroUsd: deps.defaultDailyCapMicroUsd }),
    clock,
    newId: createUuidV7Generator(clock),
    ...(deps.random === undefined ? {} : { random: deps.random }),
    ...(deps.issuer === undefined ? {} : { issuer: deps.issuer }),
  });
}
