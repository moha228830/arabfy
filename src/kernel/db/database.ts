// Transaction context (read this before using the kernel database).
//
//   withStore(storeId, fn)   opens ONE transaction on an arabfy_app connection,
//                            sets app.store_id for it (transaction-local, so it
//                            cannot outlive the commit or rollback), runs fn(tx).
//     - called again inside fn for the SAME store: runs on the same tx, same
//       connection, no new transaction. Everything commits or rolls back together,
//       which is how one use case spans modules (spec section 5.2).
//     - called inside fn for ANOTHER store, or inside withPlatform: throws AppError.
//   withPlatform(fn)         one READ ONLY transaction as arabfy_platform: enumerate
//                            what needs doing, then do each job inside withStore.
//   resolveStore(host)       host -> { id, status } through resolve_store(); the only
//                            thing the app role may do without a store.
//   currentStoreId()         the store of the running withStore, or undefined.
//
// There is deliberately no export that returns a connection or a pool: every
// arabfy_app statement runs inside withStore. The context is carried by
// AsyncLocalStorage, so it follows awaits and never leaks between requests.
import { AsyncLocalStorage } from 'node:async_hooks';
import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';
import { AppError } from '../errors.ts';
import { noteRequestStore } from '../request-scope.ts';
import { connectionConfig, type DatabaseConfig } from './config.ts';
import { observePool, type PoolObserver } from './pool-observer.ts';
import type { DbRole } from './roles.ts';

/** Tables are described by the modules that own them; the kernel knows none. */
// oxlint-disable-next-line typescript/no-empty-object-type
export interface TenantTables {}

export type Tx = Transaction<TenantTables>;

export type StoreStatus = 'pending_review' | 'active' | 'suspended' | 'closed' | 'deleted';

export interface ResolvedStore {
  readonly id: string;
  readonly status: StoreStatus;
}

export interface Database {
  withStore<T>(storeId: string, fn: (tx: Tx) => Promise<T>): Promise<T>;
  withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  resolveStore(host: string): Promise<ResolvedStore | undefined>;
  /** Ends every pool. */
  close(): Promise<void>;
}

type Context =
  | { readonly kind: 'store'; readonly owner: symbol; readonly storeId: string; readonly tx: Tx }
  | { readonly kind: 'platform'; readonly owner: symbol; readonly tx: Tx };

// One context for the whole process; each Database stamps its own symbol on it,
// so a transaction of one database is never reused by another.
const context = new AsyncLocalStorage<Context>();

/** The store of the running withStore, or undefined outside one. */
export function currentStoreId(): string | undefined {
  const running = context.getStore();
  return running?.kind === 'store' ? running.storeId : undefined;
}

/** Whether the running code is inside a transaction of withStore or withPlatform: a provider call must not be (spec 18.1). */
export function insideTransaction(): boolean {
  return context.getStore() !== undefined;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const storeStatuses: readonly StoreStatus[] = ['pending_review', 'active', 'suspended', 'closed', 'deleted'];

function toStoreStatus(value: string): StoreStatus {
  const status = storeStatuses.find((s) => s === value);
  if (status === undefined) throw new AppError('internal', 'tenancy.unknown_store_status', { details: { value } });
  return status;
}

function normaliseStoreId(storeId: string): string {
  const id = storeId.toLowerCase();
  if (!uuidPattern.test(id)) throw new AppError('invalid', 'tenancy.invalid_store_id');
  return id;
}

export function createDatabase(config: DatabaseConfig = {}, observer?: PoolObserver): Database {
  const owner = Symbol('arabfy.database');
  const connections = new Map<DbRole, Kysely<TenantTables>>();

  // One pool per role, created the first time that role is used.
  function connectionFor(role: DbRole): Kysely<TenantTables> {
    const existing = connections.get(role);
    if (existing !== undefined) return existing;
    const pool = new pg.Pool({ ...connectionConfig(role, config), max: config.poolMax ?? 10 });
    // An idle connection that dies must not crash the process; the pool drops it.
    pool.on('error', () => undefined);
    const created = new Kysely<TenantTables>({ dialect: new PostgresDialect({ pool: observer === undefined ? pool : observePool(pool, role, observer) }) });
    connections.set(role, created);
    return created;
  }

  function mismatch(wanted: Context['kind'], running: Context): AppError {
    const otherStore = wanted === 'store' && running.kind === 'store' && running.owner === owner;
    return new AppError('internal', otherStore ? 'tenancy.store_mismatch' : 'tenancy.context_mismatch', {
      details: { wanted, running: running.kind },
    });
  }

  return {
    async withStore(storeId, fn) {
      const id = normaliseStoreId(storeId);
      noteRequestStore(id);
      const running = context.getStore();
      if (running !== undefined) {
        if (running.kind === 'store' && running.owner === owner && running.storeId === id) return fn(running.tx);
        throw mismatch('store', running);
      }
      return connectionFor('arabfy_app')
        .transaction()
        .execute(async (tx) => {
          // set_config(..., true) is SET LOCAL with a bound parameter.
          await sql`SELECT set_config('app.store_id', ${id}, true)`.execute(tx);
          return context.run({ kind: 'store', owner, storeId: id, tx }, () => fn(tx));
        });
    },

    async withPlatform(fn) {
      const running = context.getStore();
      if (running !== undefined) {
        if (running.kind === 'platform' && running.owner === owner) return fn(running.tx);
        throw mismatch('platform', running);
      }
      return connectionFor('arabfy_platform')
        .transaction()
        .setAccessMode('read only')
        .execute((tx) => context.run({ kind: 'platform', owner, tx }, () => fn(tx)));
    },

    async resolveStore(host) {
      const running = context.getStore();
      const executor = running?.owner === owner ? running.tx : connectionFor('arabfy_app');
      const result = await sql<{ id: string; status: string }>`SELECT id, status FROM resolve_store(${host})`.execute(
        executor,
      );
      const row = result.rows[0];
      return row === undefined ? undefined : { id: row.id, status: toStoreStatus(row.status) };
    },

    async close() {
      const open = [...connections.values()];
      connections.clear();
      await Promise.all(open.map((k) => k.destroy()));
    },
  };
}
