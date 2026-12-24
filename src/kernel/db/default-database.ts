// The process-wide database: created on first use from the PG* environment.
// Application code imports withStore / withPlatform / resolveStore from here
// (through index.ts); tests build their own with createDatabase.
import { createDatabase, type Database, type ResolvedStore, type Tx } from './database.ts';

// disposable-cache: a pool of connections to Postgres, opened on first use; losing it means opening another
let current: Database | undefined;

function defaultDatabase(): Database {
  current ??= createDatabase();
  return current;
}

export function withStore<T>(storeId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return defaultDatabase().withStore(storeId, fn);
}

export function withPlatform<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return defaultDatabase().withPlatform(fn);
}

export function resolveStore(host: string): Promise<ResolvedStore | undefined> {
  return defaultDatabase().resolveStore(host);
}

/** Ends the pools of the process-wide database (shutdown). */
export async function closeDefaultDatabase(): Promise<void> {
  const db = current;
  current = undefined;
  await db?.close();
}
