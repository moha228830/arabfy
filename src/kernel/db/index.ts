// Public surface of the kernel database. See the comment at the top of
// database.ts for how the transaction context behaves.
export { createDatabase, currentStoreId, insideTransaction } from './database.ts';
export type { Database, ResolvedStore, StoreStatus, TenantTables, Tx } from './database.ts';
export { closeDefaultDatabase, resolveStore, withPlatform, withStore } from './default-database.ts';
export type { DatabaseConfig } from './config.ts';
export { runMigrations } from './migrate.ts';
