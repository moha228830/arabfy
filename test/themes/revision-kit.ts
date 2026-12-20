// Shared by the revision and cache tests (spec 11.6): reading a store's page
// revision, and writing the way the application does (as arabfy_app, inside a
// store transaction), so a trigger that only fires for a superuser cannot pass.
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { TestDatabase } from '../support/test-database.ts';
import { asStore } from './db-seed.ts';

/** The store's revision as the database holds it; a store nothing has changed yet is at 0. */
export async function revisionOf(td: TestDatabase, storeId: string): Promise<number> {
  const r = await td.admin.query<{ revision: string }>('SELECT revision FROM store_revision WHERE store_id = $1', [storeId]);
  return Number(r.rows[0]?.revision ?? 0);
}

/** One application-role pool per test database: rawPool opens a new one on every call. */
const appPools = new WeakMap<TestDatabase, pg.Pool>();

function appPool(td: TestDatabase): pg.Pool {
  const known = appPools.get(td);
  if (known !== undefined) return known;
  const made = td.rawPool('arabfy_app', 2);
  appPools.set(td, made);
  return made;
}

/** One statement as arabfy_app in a store transaction (what a use case does). */
export async function runAsApp(td: TestDatabase, storeId: string, text: string, params: readonly unknown[] = []): Promise<void> {
  await runAllAsApp(td, storeId, [[text, params]]);
}

/** Several statements in ONE store transaction, as arabfy_app; it commits when the last has run. */
export async function runAllAsApp(td: TestDatabase, storeId: string, statements: readonly (readonly [string, readonly unknown[]])[]): Promise<void> {
  await asStore(appPool(td), storeId, async (client) => {
    for (const [text, params] of statements) await client.query(text, [...params]);
  });
}

/** The store's default location, made when the test needs stock. */
export async function defaultLocation(td: TestDatabase, storeId: string): Promise<string> {
  const found = await td.admin.query<{ id: string }>('SELECT id FROM locations WHERE store_id = $1 AND is_default', [storeId]);
  const existing = found.rows[0]?.id;
  if (existing !== undefined) return existing;
  const id = randomUUID();
  await td.admin.query(`INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES ($1, $2, 'Main', true, now())`, [storeId, id]);
  return id;
}

/** Gives a tracked variant `available` units at the default location (the trigger of migration 0011 sums them into the variant). */
export async function stockLevel(td: TestDatabase, storeId: string, variantId: string, available: number): Promise<void> {
  const location = await defaultLocation(td, storeId);
  await td.admin.query(
    `INSERT INTO inventory_levels (store_id, variant_id, location_id, available) VALUES ($1, $2, $3, $4)
     ON CONFLICT (store_id, variant_id, location_id) DO UPDATE SET available = EXCLUDED.available`,
    [storeId, variantId, location, available],
  );
}

/** One order taking `quantity` of a variant: the catalog's own function, as the application role calls it. */
export async function reserve(td: TestDatabase, storeId: string, variantId: string, quantity = 1): Promise<void> {
  await runAsApp(td, storeId, `SELECT * FROM stock_reserve($1, NULL, $2::uuid[], $3::integer[], 'system', 'test', now())`, [
    randomUUID(),
    [variantId],
    [quantity],
  ]);
}
