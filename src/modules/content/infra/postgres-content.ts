// ContentRepository on Postgres through the kernel's withStore (the app role,
// row level security on, one transaction). The rules that must hold whatever
// the code does (field definitions well formed, 50 types, 2000 entries, the
// forms' shapes) are the database's, in migration 0012; this file says which
// statement to run and turns a refusal into the module's error.
//
// Two reads reach into other modules' data, through a function and a view and both on the
// same transaction: the files of the theme versions that can be live
// (content_theme_sources, CNT-2) and the store's own address
// (pub_stores_profile, CNT-4).
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { ContentRepository, ContentTransaction } from '../application/ports.ts';
import { draftMethods } from './drafts-sql.ts';
import { toEntryRecord, toPageRecord, toSubmissionRecord, toTypeRecord, translate, type EntryRow, type PageRow, type SubmissionRow, type TypeRow } from './rows.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

interface ThemeSourceRow {
  readonly version_id: string;
  readonly version_status: string;
  readonly path: string;
  readonly content: string;
}

function transaction(tx: Tx, storeId: string): ContentTransaction {
  const typeRows = (handle?: string, lock = sql``) =>
    sql<TypeRow>`
      SELECT id, handle, name_ar, name_en, field_defs, created_at, created_by_job,
        (SELECT count(*)::int FROM content_entries e WHERE e.type_id = content_types.id) AS entry_count FROM content_types
      ${handle === undefined ? sql`` : sql`WHERE handle = ${handle}`}
      ORDER BY handle ${lock}`.execute(tx);

  return {
    ...draftMethods(tx, storeId),
    async types() {
      return (await typeRows()).rows.map(toTypeRecord);
    },

    async type(handle) {
      const row = (await typeRows(handle)).rows[0];
      return row === undefined ? undefined : toTypeRecord(row);
    },

    async lockType(handle, mode) {
      const row = (await typeRows(handle, mode === 'update' ? sql`FOR UPDATE` : sql`FOR SHARE`)).rows[0];
      return row === undefined ? undefined : toTypeRecord(row);
    },

    async insertType(t) {
      await sql`
        INSERT INTO content_types (store_id, id, handle, name_ar, name_en, field_defs, created_at, created_by_job)
        VALUES (${storeId}, ${t.id}, ${t.handle}, ${t.nameAr}, ${t.nameEn}, ${JSON.stringify(t.fields)}::jsonb, ${t.at}, ${t.createdByJob ?? null}::uuid)`.execute(tx);
    },

    async updateType(id, change) {
      await sql`
        UPDATE content_types SET name_ar = ${change.nameAr}, name_en = ${change.nameEn}, field_defs = ${JSON.stringify(change.fields)}::jsonb
        WHERE id = ${id}`.execute(tx);
    },

    async deleteType(id) {
      await sql`DELETE FROM content_entries WHERE type_id = ${id}`.execute(tx);
      await sql`DELETE FROM content_types WHERE id = ${id}`.execute(tx);
    },

    async themeSources() {
      // Only a file that mentions `content` at all can read a content type.
      const r = await sql<ThemeSourceRow>`
        SELECT version_id, version_status, path, content FROM content_theme_sources()
        WHERE position('content' in content) > 0
        ORDER BY version_created_at, version_id, path`.execute(tx);
      return r.rows.map((row) => ({ versionId: row.version_id, versionStatus: row.version_status, path: row.path, content: row.content }));
    },

    async stripField(typeId, key) {
      await sql`UPDATE content_entries SET field_values = field_values - ${key}::text WHERE type_id = ${typeId}`.execute(tx);
    },

    async entries(typeId, query) {
      const status = query.status === undefined ? sql`` : sql`AND status = ${query.status}`;
      const counted = await sql<{ n: number }>`SELECT count(*)::int AS n FROM content_entries WHERE type_id = ${typeId} ${status}`.execute(tx);
      const r = await sql<EntryRow>`
        SELECT id, type_id, status, position, field_values, created_at, updated_at, created_by_job FROM content_entries
        WHERE type_id = ${typeId} ${status}
        ORDER BY position, created_at, id LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
      return { items: r.rows.map(toEntryRecord), total: counted.rows[0]?.n ?? 0 };
    },

    async entry(typeId, id) {
      const r = await sql<EntryRow>`
        SELECT id, type_id, status, position, field_values, created_at, updated_at, created_by_job FROM content_entries
        WHERE type_id = ${typeId} AND id = ${id}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toEntryRecord(row);
    },

    async nextPosition(typeId) {
      const r = await sql<{ next: number }>`SELECT COALESCE(max(position) + 1, 0)::int AS next FROM content_entries WHERE type_id = ${typeId}`.execute(tx);
      return r.rows[0]?.next ?? 0;
    },

    async insertEntry(e) {
      await sql`
        INSERT INTO content_entries (store_id, id, type_id, status, position, field_values, created_at, updated_at, created_by_job)
        VALUES (${storeId}, ${e.id}, ${e.typeId}, ${e.status}, ${e.position}, ${JSON.stringify(e.values)}::jsonb, ${e.at}, ${e.at}, ${e.createdByJob ?? null}::uuid)`.execute(tx);
    },

    async updateEntry(id, change) {
      await sql`
        UPDATE content_entries SET status = ${change.status}, position = ${change.position},
          field_values = ${JSON.stringify(change.values)}::jsonb, updated_at = ${change.at}
        WHERE id = ${id}`.execute(tx);
    },

    async jobEntries(jobId) {
      const r = await sql<EntryRow>`
        SELECT id, type_id, status, position, field_values, created_at, updated_at, created_by_job FROM content_entries
        WHERE created_by_job = ${jobId}::uuid ORDER BY created_at, id`.execute(tx);
      return r.rows.map(toEntryRecord);
    },

    async page(handle) {
      const r = await sql<PageRow>`
        SELECT id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at, created_by_job
        FROM content_pages WHERE handle = ${handle}`.execute(tx);
      const row = r.rows[0];
      return row === undefined ? undefined : toPageRecord(row);
    },

    async insertPage(p) {
      await sql`
        INSERT INTO content_pages (store_id, id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at, created_by_job)
        VALUES (${storeId}, ${p.id}, ${p.handle}, ${p.status}, ${p.titleAr}, ${p.titleEn}, ${p.bodyAr}, ${p.bodyEn}, ${p.template}, ${p.at}, ${p.at}, ${p.createdByJob ?? null}::uuid)`.execute(tx);
    },

    async updatePage(id, change) {
      await sql`
        UPDATE content_pages SET title_ar = ${change.titleAr}, title_en = ${change.titleEn}, body_ar = ${change.bodyAr}, body_en = ${change.bodyEn},
          template = ${change.template}, status = ${change.status}, updated_at = ${change.at}
        WHERE id = ${id}`.execute(tx);
    },

    async jobPages(jobId) {
      const r = await sql<PageRow>`
        SELECT id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at, created_by_job
        FROM content_pages WHERE created_by_job = ${jobId}::uuid ORDER BY created_at, id`.execute(tx);
      return r.rows.map(toPageRecord);
    },

    async aiDraftPages(limit) {
      const r = await sql<PageRow>`
        SELECT id, handle, status, title_ar, title_en, body_ar, body_en, template, created_at, updated_at, created_by_job
        FROM content_pages WHERE created_by_job IS NOT NULL AND status = 'draft' ORDER BY created_at, id LIMIT ${limit}`.execute(tx);
      return r.rows.map(toPageRecord);
    },

    async deleteEntry(id) {
      await sql`DELETE FROM content_entries WHERE id = ${id}`.execute(tx);
    },

    async countHit(scope, key, windowStart) {
      const r = await sql<{ hits: number }>`
        INSERT INTO form_rate_windows (store_id, scope, key, window_start, hits)
        VALUES (${storeId}, ${scope}, ${key}, ${windowStart}, 1)
        ON CONFLICT (store_id, scope, key, window_start) DO UPDATE SET hits = form_rate_windows.hits + 1
        RETURNING hits`.execute(tx);
      const hits = r.rows[0]?.hits ?? 1;
      // A new window is the moment to forget the old ones; a day is longer than any window.
      if (hits === 1) await sql`DELETE FROM form_rate_windows WHERE window_start < ${new Date(windowStart.getTime() - DAY_MS)}`.execute(tx);
      return hits;
    },

    async storeContact() {
      const r = await sql<{ email: string | null; name_ar: string; name_en: string }>`SELECT email, name_ar, name_en FROM pub_stores_profile`.execute(tx);
      const row = r.rows[0];
      const email = row?.email?.trim();
      return { email: email === undefined || email === '' ? undefined : email, name: row === undefined ? '' : row.name_ar || row.name_en };
    },

    async insertSubmission(s) {
      await sql`
        INSERT INTO form_submissions (store_id, id, kind, name, email, phone, message, ip_hash, created_at)
        VALUES (${storeId}, ${s.id}, ${s.kind}, ${s.name}, ${s.email}, ${s.phone}, ${s.message}, ${s.ipHash}, ${s.at})`.execute(tx);
    },

    async setMailStatus(id, status) {
      await sql`UPDATE form_submissions SET mail_status = ${status} WHERE id = ${id}`.execute(tx);
    },

    async submissions(query) {
      const counted = await sql<{ n: number }>`SELECT count(*)::int AS n FROM form_submissions`.execute(tx);
      const r = await sql<SubmissionRow>`
        SELECT id, kind, name, email, phone, message, mail_status, created_at FROM form_submissions
        ORDER BY created_at DESC, id DESC LIMIT ${query.limit} OFFSET ${query.offset}`.execute(tx);
      return { items: r.rows.map(toSubmissionRecord), total: counted.rows[0]?.n ?? 0 };
    },

    async deleteSubmission(id) {
      const r = await sql`DELETE FROM form_submissions WHERE id = ${id}`.execute(tx);
      return (r.numAffectedRows ?? 0n) > 0n;
    },
  };
}

export function createPostgresContent(db: Database): ContentRepository {
  return {
    async inStore(storeId, work) {
      try {
        return await db.withStore(storeId, (tx) => work(transaction(tx, storeId)));
      } catch (error) {
        throw translate(error);
      }
    },
  };
}
