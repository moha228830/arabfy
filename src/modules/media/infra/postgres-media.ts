// MediaRepository on Postgres, through the kernel's withStore (the app role, row
// level security on): every statement runs inside one store's transaction, so the
// database itself answers a store only its own rows.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { MediaRepository } from '../application/ports.ts';
import { isMediaType, type MediaKind, type MediaObject } from '../domain/media.ts';

interface Row {
  readonly id: string;
  readonly kind: string;
  readonly content_type: string;
  readonly byte_size: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly sha256: string;
  readonly storage_key: string;
  readonly created_at: Date;
}

const COLUMNS = sql`id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at`;

function toObject(row: Row): MediaObject {
  const kind: MediaKind | undefined = row.kind === 'image' || row.kind === 'font' ? row.kind : undefined;
  if (kind === undefined || !isMediaType(row.content_type)) throw new AppError('internal', 'media.unreadable_row');
  return {
    id: row.id,
    kind,
    contentType: row.content_type,
    byteSize: row.byte_size,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    sha256: row.sha256,
    storageKey: row.storage_key,
    createdAt: row.created_at,
  };
}

export function createPostgresMedia(db: Pick<Database, 'withStore'>): MediaRepository {
  return {
    insert: (storeId, o) =>
      db.withStore(storeId, async (tx) => {
        const inserted = await sql<Row>`
          INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at)
          VALUES (${storeId}, ${o.id}, ${o.kind}, ${o.contentType}, ${o.byteSize}, ${o.width ?? null}, ${o.height ?? null}, ${o.sha256}, ${o.storageKey}, ${o.createdAt})
          ON CONFLICT (store_id, sha256) DO NOTHING
          RETURNING ${COLUMNS}`.execute(tx);
        const row = inserted.rows[0];
        if (row !== undefined) return { object: toObject(row), created: true };
        const existing = await sql<Row>`SELECT ${COLUMNS} FROM media_objects WHERE store_id = ${storeId} AND sha256 = ${o.sha256}`.execute(tx);
        const found = existing.rows[0];
        if (found === undefined) throw new AppError('conflict', 'media.insert_raced');
        return { object: toObject(found), created: false };
      }),

    list: (storeId, query) =>
      db.withStore(storeId, async (tx) => {
        const rows = await sql<Row>`
          SELECT ${COLUMNS} FROM media_objects
          WHERE store_id = ${storeId} ${query.after === undefined ? sql`` : sql`AND id < ${query.after}`}
          ORDER BY id DESC LIMIT ${query.limit}`.execute(tx);
        return rows.rows.map(toObject);
      }),

    find: (storeId, id) =>
      db.withStore(storeId, async (tx) => {
        const rows = await sql<Row>`SELECT ${COLUMNS} FROM media_objects WHERE store_id = ${storeId} AND id = ${id}`.execute(tx);
        const row = rows.rows[0];
        return row === undefined ? undefined : toObject(row);
      }),

    remove: (storeId, id) =>
      db.withStore(storeId, async (tx) => {
        const rows = await sql<Row>`DELETE FROM media_objects WHERE store_id = ${storeId} AND id = ${id} RETURNING ${COLUMNS}`.execute(tx);
        const row = rows.rows[0];
        return row === undefined ? undefined : toObject(row);
      }),
  };
}
