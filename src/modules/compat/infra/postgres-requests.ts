// The service requests, their files and the start operations on Postgres. All
// three tables are platform tables (no store_id): the kernel opens an arabfy_app
// transaction only through withStore, so, as the identity store does, they are
// reached under the reserved all-zero scope, which names no real store.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { ServiceRequestRow, ServiceRequestStore, StartOperations } from '../application/start-ports.ts';

const PLATFORM_SCOPE = '00000000-0000-0000-0000-000000000000';

interface Row {
  id: string;
  kind: string;
  status: string;
  account_id: string | null;
  source: string;
  name: string | null;
  phone: string;
  need: string;
  logo_id: string | null;
  logo_type: string | null;
  voice_id: string | null;
  voice_type: string | null;
  created_at: Date;
  updated_at: Date;
}

const SELECT = sql`
  SELECT r.id, r.kind, r.status, r.account_id, r.source, r.name, r.phone, r.need,
         r.logo_id, l.media_type AS logo_type, r.voice_id, v.media_type AS voice_type, r.created_at, r.updated_at
    FROM service_requests r
    LEFT JOIN service_uploads l ON l.id = r.logo_id
    LEFT JOIN service_uploads v ON v.id = r.voice_id`;

function statusOf(value: string): ServiceRequestRow['status'] {
  return value === 'replied' || value === 'closed' ? value : 'pending';
}

function toRow(row: Row): ServiceRequestRow {
  return {
    id: row.id,
    kind: row.kind,
    status: statusOf(row.status),
    accountId: row.account_id ?? undefined,
    source: row.source,
    name: row.name ?? undefined,
    phone: row.phone,
    need: row.need,
    logo: row.logo_id === null || row.logo_type === null ? undefined : { id: row.logo_id, mediaType: row.logo_type },
    voice: row.voice_id === null || row.voice_type === null ? undefined : { id: row.voice_id, mediaType: row.voice_type },
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createPostgresRequests(db: Pick<Database, 'withStore'>): ServiceRequestStore {
  return {
    insert: (row) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        await sql`
          INSERT INTO service_requests (id, kind, status, account_id, source, name, phone, need, logo_id, voice_id, created_at, updated_at)
          VALUES (${row.id}, ${row.kind}, ${row.status}, ${row.accountId ?? null}, ${row.source}, ${row.name ?? null}, ${row.phone}, ${row.need},
                  ${row.logo?.id ?? null}, ${row.voice?.id ?? null}, ${row.createdAt}, ${row.updatedAt})`.execute(tx);
      }),

    findRepeat: (source, kind, phone, need, since) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        const found = await sql<Row>`${SELECT}
          WHERE r.source = ${source} AND r.kind = ${kind} AND r.phone = ${phone} AND r.need = ${need} AND r.created_at >= ${since}
          ORDER BY r.created_at DESC LIMIT 1`.execute(tx);
        const row = found.rows[0];
        return row === undefined ? undefined : toRow(row);
      }),

    listForAccount: (accountId) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        const found = await sql<Row>`${SELECT} WHERE r.account_id = ${accountId} ORDER BY r.created_at DESC LIMIT 100`.execute(tx);
        return found.rows.map(toRow);
      }),

    putUpload: (upload) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        await sql`
          INSERT INTO service_uploads (id, kind, media_type, byte_size, bytes, account_id, source, created_at)
          VALUES (${upload.id}, ${upload.kind}, ${upload.mediaType}, ${upload.bytes.byteLength}, ${Buffer.from(upload.bytes)},
                  ${upload.accountId ?? null}, ${upload.source}, ${upload.at})`.execute(tx);
      }),

    findFreeUpload: (id, kind) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) return undefined;
        const found = await sql<{ id: string; media_type: string }>`
          SELECT u.id, u.media_type FROM service_uploads u
           WHERE u.id = ${id} AND u.kind = ${kind}
             AND NOT EXISTS (SELECT 1 FROM service_requests r WHERE r.logo_id = u.id OR r.voice_id = u.id)`.execute(tx);
        const row = found.rows[0];
        return row === undefined ? undefined : { id: row.id, mediaType: row.media_type };
      }),
  };
}

export function createPostgresOperations(db: Pick<Database, 'withStore'>): StartOperations {
  return {
    claim: (accountId, operationId, storeId, at) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        await sql`
          INSERT INTO starter_operations (account_id, operation_id, created_store_id, created_at)
          VALUES (${accountId}, ${operationId}, ${storeId}, ${at})
          ON CONFLICT (account_id, operation_id) DO NOTHING`.execute(tx);
        const standing = await sql<{ created_store_id: string }>`
          SELECT created_store_id FROM starter_operations WHERE account_id = ${accountId} AND operation_id = ${operationId}`.execute(tx);
        return standing.rows[0]?.created_store_id ?? storeId;
      }),

    find: (accountId, operationId) =>
      db.withStore(PLATFORM_SCOPE, async (tx) => {
        const found = await sql<{ created_store_id: string }>`
          SELECT created_store_id FROM starter_operations WHERE account_id = ${accountId} AND operation_id = ${operationId}`.execute(tx);
        return found.rows[0]?.created_store_id;
      }),
  };
}
