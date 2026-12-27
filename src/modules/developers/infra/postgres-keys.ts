// The API key rows (spec 18.12, table api_keys). A key is found across stores by its public id, as the platform role (read
// only); everything else runs inside the key's store.
import { sql } from 'kysely';
import type { Scope } from '../../../kernel/actor.ts';
import type { Database } from '../../../kernel/db/index.ts';
import type { KeyRepository, KeyRow } from '../application/ports.ts';

interface Row {
  id: string;
  store_id: string;
  public_id: string;
  name: string;
  scopes: Scope[];
  created_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  last_used_at: Date | null;
}

const FIELDS = sql`id, store_id, public_id, name, scopes, created_at, expires_at, revoked_at, last_used_at`;

const toKey = (r: Row): KeyRow => ({
  id: r.id,
  storeId: r.store_id,
  publicId: r.public_id,
  name: r.name,
  scopes: r.scopes,
  createdAt: r.created_at,
  expiresAt: r.expires_at ?? undefined,
  revokedAt: r.revoked_at ?? undefined,
  lastUsedAt: r.last_used_at ?? undefined,
});

export function createPostgresKeys(db: Pick<Database, 'withStore' | 'withPlatform'>): KeyRepository {
  return {
    list: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<Row>`SELECT ${FIELDS} FROM api_keys WHERE store_id = ${storeId}::uuid ORDER BY created_at DESC, id`.execute(tx);
        return r.rows.map(toKey);
      }),
    insert: (storeId, row) =>
      db.withStore(storeId, async (tx) => {
        await sql`
          INSERT INTO api_keys (store_id, id, public_id, token_hash, name, scopes, created_by, created_at, expires_at)
          VALUES (${storeId}::uuid, ${row.id}::uuid, ${row.publicId}, ${row.hash}, ${row.name}, ${[...row.scopes]}::text[], ${row.createdBy}::uuid, ${row.createdAt}, ${row.expiresAt ?? null})`.execute(tx);
      }),
    revoke: (storeId, keyId, at) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql`UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ${at}) WHERE store_id = ${storeId}::uuid AND id = ${keyId}::uuid RETURNING id`.execute(tx);
        return r.rows.length > 0;
      }),
    findByPublicId: (publicId) =>
      db.withPlatform(async (tx) => {
        const r = await sql<Row & { token_hash: Buffer }>`SELECT ${FIELDS}, token_hash FROM api_keys WHERE public_id = ${publicId}`.execute(tx);
        const row = r.rows[0];
        return row === undefined ? undefined : { ...toKey(row), hash: row.token_hash };
      }),
    touch: (storeId, keyId, at, before) =>
      db.withStore(storeId, async (tx) => {
        await sql`UPDATE api_keys SET last_used_at = ${at} WHERE store_id = ${storeId}::uuid AND id = ${keyId}::uuid AND (last_used_at IS NULL OR last_used_at <= ${before})`.execute(tx);
      }),
  };
}

/** The names of a store's API keys, for the activity log (spec 18.13): a revoked key keeps its name there. */
export function createPostgresKeyNames(db: Pick<Database, 'withStore'>): (storeId: string, ids: readonly string[]) => Promise<ReadonlyMap<string, string>> {
  return async (storeId, ids) => {
    const wanted = ids.filter((id) => /^[0-9a-f-]{36}$/iu.test(id));
    if (wanted.length === 0) return new Map();
    return db.withStore(storeId, async (tx) => {
      const r = await sql<{ id: string; name: string }>`SELECT id, name FROM api_keys WHERE store_id = ${storeId}::uuid AND id = ANY(${wanted}::uuid[])`.execute(tx);
      return new Map(r.rows.map((row) => [row.id, row.name]));
    });
  };
}
