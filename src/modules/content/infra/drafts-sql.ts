// The statements behind the clean-up of a failed job's drafts (spec 12.2): what is known of each type, entry and
// page the job made, and the removal of the ones the use case decided on. The decision is the use case's; this
// only reads facts and deletes ids. Everything runs on the store's transaction, so row level security is on.
import { sql } from 'kysely';
import type { Tx } from '../../../kernel/db/index.ts';
import type { ContentTransaction } from '../application/ports.ts';

type DraftMethods = Pick<ContentTransaction, 'actingAsAi' | 'jobDraftFacts' | 'deleteEntries' | 'deletePages'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface TypeRow {
  readonly id: string;
  readonly handle: string;
  readonly touched_by_person: boolean;
  readonly entry_ids: string[];
}

interface EntryRow {
  readonly id: string;
  readonly type_id: string;
  readonly status: string;
  readonly touched_by_person: boolean;
  readonly referenced: boolean;
}

interface PageRow {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly touched_by_person: boolean;
}

export function draftMethods(tx: Tx, storeId: string): DraftMethods {
  return {
    async actingAsAi() {
      await sql`SELECT set_config('app.actor_kind', 'ai_job', true)`.execute(tx);
    },

    async jobDraftFacts(jobId) {
      if (!UUID.test(jobId)) return { types: [], entries: [], pages: [] };
      const types = await sql<TypeRow>`
        SELECT t.id, t.handle, t.touched_by_person,
          ARRAY(SELECT e.id FROM content_entries e WHERE e.store_id = t.store_id AND e.type_id = t.id ORDER BY e.id) AS entry_ids
        FROM content_types t WHERE t.store_id = ${storeId} AND t.created_by_job = ${jobId}::uuid ORDER BY t.created_at, t.id`.execute(tx);
      // An entry is "referenced" when another entry that the clean-up would keep holds its id in a field value.
      const entries = await sql<EntryRow>`
        SELECT e.id, e.type_id, e.status, e.touched_by_person,
          EXISTS (SELECT 1 FROM content_entries o
                   WHERE o.store_id = e.store_id AND o.id <> e.id AND position(e.id::text in o.field_values::text) > 0
                     AND NOT (o.created_by_job IS NOT DISTINCT FROM ${jobId}::uuid AND o.status = 'draft' AND NOT o.touched_by_person)) AS referenced
        FROM content_entries e WHERE e.store_id = ${storeId} AND e.created_by_job = ${jobId}::uuid ORDER BY e.created_at, e.id`.execute(tx);
      const pages = await sql<PageRow>`
        SELECT id, handle, status, touched_by_person FROM content_pages
        WHERE store_id = ${storeId} AND created_by_job = ${jobId}::uuid ORDER BY created_at, id`.execute(tx);
      return {
        types: types.rows.map((r) => ({ id: r.id, handle: r.handle, touchedByPerson: r.touched_by_person, entryIds: r.entry_ids })),
        entries: entries.rows.map((r) => ({ id: r.id, typeId: r.type_id, status: r.status, touchedByPerson: r.touched_by_person, referenced: r.referenced })),
        pages: pages.rows.map((r) => ({ id: r.id, handle: r.handle, status: r.status, touchedByPerson: r.touched_by_person })),
      };
    },

    async deleteEntries(ids) {
      if (ids.length === 0) return;
      await sql`DELETE FROM content_entries WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
    },

    async deletePages(ids) {
      if (ids.length === 0) return;
      await sql`DELETE FROM content_pages WHERE store_id = ${storeId} AND id = ANY(${[...ids]}::uuid[])`.execute(tx);
    },
  };
}
