// The stock statements of the catalog on Postgres: the functions of migration
// 0011 do the work (one atomic statement per line, variants locked in the order
// of their id); this says which to call and reads back what they return.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { CatalogTransaction, LevelChange, ReleasedLine, ReservedLine } from '../application/ports.ts';

type StockMethods = Pick<CatalogTransaction, 'locations' | 'variantExists' | 'levels' | 'setStock' | 'adjustStock' | 'untrackStock' | 'reserve' | 'release'>;

interface LevelRow {
  readonly out_level: string;
  readonly out_location: string;
  readonly out_version: number;
  readonly out_before: number | null;
  readonly out_available: number;
  readonly out_threshold: number;
}

interface ReservedRow {
  readonly out_variant: string;
  readonly out_location: string;
  readonly out_level: string;
  readonly out_version: number;
  readonly out_available: number;
  readonly out_threshold: number;
  readonly out_quantity: number;
}

interface ReleasedRow {
  readonly out_variant: string;
  readonly out_location: string;
  readonly out_available: number;
  readonly out_quantity: number;
}

export function stockMethods(tx: Tx, storeId: string): StockMethods {
  return {
    async locations() {
      const r = await sql<{ id: string; name: string; is_default: boolean }>`
        SELECT id, name, is_default FROM locations WHERE store_id = ${storeId} ORDER BY is_default DESC, created_at, id`.execute(tx);
      return r.rows.map((row) => ({ id: row.id, name: row.name, isDefault: row.is_default }));
    },

    async variantExists(variantId) {
      const r = await sql`SELECT 1 FROM catalog_variants WHERE store_id = ${storeId} AND id = ${variantId}`.execute(tx);
      return r.rows.length > 0;
    },

    async levels(variantId) {
      const r = await sql<{ location_id: string; version: number; available: number; low_threshold: number }>`
        SELECT location_id, version, available, low_threshold FROM inventory_levels
        WHERE store_id = ${storeId} AND variant_id = ${variantId} ORDER BY location_id`.execute(tx);
      return r.rows.map((row) => ({ locationId: row.location_id, version: row.version, available: row.available, lowThreshold: row.low_threshold }));
    },

    async setStock(input): Promise<LevelChange> {
      const r = await sql<LevelRow>`
        SELECT * FROM stock_set(${input.variantId}::uuid, ${input.locationId ?? null}::uuid, ${input.available}::integer,
                                ${input.lowThreshold ?? null}::integer, ${input.who.kind}, ${input.who.id}, ${input.at}::timestamptz)`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('stock_set returned no row');
      return { variantId: input.variantId, locationId: row.out_location, levelId: row.out_level, version: row.out_version, before: row.out_before, available: row.out_available, threshold: row.out_threshold };
    },

    async adjustStock(input): Promise<LevelChange> {
      const r = await sql<LevelRow>`
        SELECT * FROM stock_adjust(${input.variantId}::uuid, ${input.locationId ?? null}::uuid, ${input.delta}::integer, ${input.expectedVersion}::integer,
                                   ${input.who.kind}, ${input.who.id}, ${input.at}::timestamptz)`.execute(tx);
      const row = r.rows[0];
      if (row === undefined) throw new Error('stock_adjust returned no row');
      return { variantId: input.variantId, locationId: row.out_location, levelId: row.out_level, version: row.out_version, before: row.out_before, available: row.out_available, threshold: row.out_threshold };
    },

    async untrackStock(variantId, who, at) {
      await sql`SELECT stock_untrack(${variantId}::uuid, ${who.kind}, ${who.id}, ${at}::timestamptz)`.execute(tx);
    },

    async reserve(input): Promise<readonly ReservedLine[]> {
      const r = await sql<ReservedRow>`
        SELECT * FROM stock_reserve(${input.orderId}::uuid, ${input.locationId ?? null}::uuid, ${[...input.variantIds]}::uuid[],
                                    ${[...input.quantities]}::integer[], ${input.who.kind}, ${input.who.id}, ${input.at}::timestamptz)`.execute(tx);
      return r.rows.map((row) => ({
        variantId: row.out_variant,
        locationId: row.out_location,
        levelId: row.out_level,
        version: row.out_version,
        before: row.out_available + row.out_quantity,
        available: row.out_available,
        threshold: row.out_threshold,
        quantity: row.out_quantity,
      }));
    },

    async release(input): Promise<readonly ReleasedLine[]> {
      const r = await sql<ReleasedRow>`
        SELECT * FROM stock_release(${input.orderId}::uuid, ${input.who.kind}, ${input.who.id}, ${input.at}::timestamptz)`.execute(tx);
      return r.rows.map((row) => ({ variantId: row.out_variant, locationId: row.out_location, available: row.out_available, quantity: row.out_quantity }));
    },
  };
}
