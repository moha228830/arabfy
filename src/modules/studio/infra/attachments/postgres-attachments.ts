// The merchant's attached files in Postgres (migration 0023): the shelf of a store and, once a
// request takes the files for its job, what the read_upload tool may list and open. Every
// statement runs in the store's own transaction, so row level security keeps one store's files
// from another's, and a job's files are found by the job's id inside that store, never by the id
// of a file alone.
import { sql } from 'kysely';
import type { Clock } from '../../../../kernel/clock.ts';
import type { Database } from '../../../../kernel/db/index.ts';
import { newId } from '../../../../kernel/ids.ts';
import { ATTACHMENT_LIMITS, checkAttachment } from '../../application/attachments/rules.ts';
import type { AttachmentShelf } from '../../application/attachments/shelf.ts';
import type { UploadSource } from '../../application/tools/uploads.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PostgresAttachments extends AttachmentShelf {
  /** A job's files, in the order they were attached. Nothing of another job or another store. */
  listFor(claims: JobTokenClaims): Promise<readonly { readonly id: string; readonly name: string }[]>;
  bytesOf(claims: JobTokenClaims, id: string): Promise<Uint8Array | undefined>;
  /** The source read_upload is built on. */
  readonly uploads: UploadSource;
  /** Removes the store's files that no job took within a day. Returns how many. Not scheduled yet. */
  sweep(storeId: string): Promise<number>;
}

export function createPostgresAttachments(db: Pick<Database, 'withStore'>, clock: Clock): PostgresAttachments {
  const self: PostgresAttachments = {
    async add(storeId, accountId, rawName, bytes) {
      const checked = checkAttachment(rawName, bytes);
      if (!checked.ok) return { ok: false, reason: checked.reason };
      return db.withStore(storeId, async (tx) => {
        // Two files attached at once must not both slip in as the tenth.
        await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`attachments:${storeId}`}, 0))`.execute(tx);
        const waiting = await sql<{ n: string }>`SELECT count(*)::text AS n FROM build_attachments WHERE store_id = ${storeId} AND job_id IS NULL`.execute(tx);
        if (Number(waiting.rows[0]?.n ?? '0') >= ATTACHMENT_LIMITS.maxFiles) return { ok: false as const, reason: 'too_many' as const };
        const id = newId();
        await sql`
          INSERT INTO build_attachments (store_id, id, job_id, file_name, media_type, byte_size, bytes, created_by, created_at)
          VALUES (${storeId}, ${id}, NULL, ${checked.name}, ${checked.mediaType}, ${bytes.byteLength}, ${Buffer.from(bytes)}, ${accountId}, ${clock.now()})`.execute(tx);
        return { ok: true as const, file: { id, name: checked.name } };
      });
    },
    remove: (storeId, id) =>
      db.withStore(storeId, async (tx) => {
        const gone = await sql`DELETE FROM build_attachments WHERE store_id = ${storeId} AND id = ${id} AND job_id IS NULL`.execute(tx);
        return Number(gone.numAffectedRows ?? 0n) > 0;
      }),
    list: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const rows = await sql<{ id: string; file_name: string }>`
          SELECT id, file_name FROM build_attachments WHERE store_id = ${storeId} AND job_id IS NULL ORDER BY id`.execute(tx);
        return rows.rows.map((row) => ({ id: row.id, name: row.file_name }));
      }),
    assign: (storeId, jobId) =>
      db.withStore(storeId, async (tx) => {
        const given = await sql`UPDATE build_attachments SET job_id = ${jobId} WHERE store_id = ${storeId} AND job_id IS NULL`.execute(tx);
        return Number(given.numAffectedRows ?? 0n);
      }),
    listFor: (claims) =>
      db.withStore(claims.storeId, async (tx) => {
        const rows = await sql<{ id: string; file_name: string }>`
          SELECT id, file_name FROM build_attachments WHERE store_id = ${claims.storeId} AND job_id = ${claims.jobId} ORDER BY id`.execute(tx);
        return rows.rows.map((row) => ({ id: row.id, name: row.file_name }));
      }),
    bytesOf: (claims, id) =>
      db.withStore(claims.storeId, async (tx) => {
        const rows = await sql<{ bytes: Buffer }>`
          SELECT bytes FROM build_attachments WHERE store_id = ${claims.storeId} AND job_id = ${claims.jobId} AND id = ${id}`.execute(tx);
        const found = rows.rows[0]?.bytes;
        return found === undefined ? undefined : new Uint8Array(found);
      }),
    sweep: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const cutoff = new Date(clock.now().getTime() - DAY_MS);
        const swept = await sql<{ n: number }>`SELECT build_attachments_sweep(${cutoff}) AS n`.execute(tx);
        return swept.rows[0]?.n ?? 0;
      }),
    uploads: {
      list: (claims) => self.listFor(claims),
      bytes: (claims, id) => self.bytesOf(claims, id),
    },
  };
  return self;
}
