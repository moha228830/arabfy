// ThemeVersionStore on Postgres, through the kernel's withStore: the app role,
// row level security on. The rules (a version is born a draft, its files are
// written while it is one, status moves along 11.4, `passed` needs a real gate
// result) are the database's; this file says which rows to write.
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Database } from '../../../../kernel/db/index.ts';
import type { ThemeVersionStore, VersionHistoryRow } from '../../application/save-version.ts';
import { ACTOR_KINDS, VERSION_SOURCES } from '../../domain/provenance.ts';

interface HistorySql {
  readonly id: string;
  readonly status: VersionHistoryRow['status'];
  readonly source: string;
  readonly actor_kind: string;
  readonly actor_id: string | null;
  readonly summary: string | null;
  readonly created_at: Date;
}

function sha256Hex(data: string | Uint8Array): string {
  return typeof data === 'string' ? createHash('sha256').update(data, 'utf8').digest('hex') : createHash('sha256').update(data).digest('hex');
}

export function createPostgresThemeVersions(db: Pick<Database, 'withStore'>): ThemeVersionStore {
  return {
    createDraft: (draft) =>
      db.withStore(draft.storeId, async (tx) => {
        await sql`
          INSERT INTO theme_versions (store_id, id, parent_id, status, contract_version, source, actor_kind, actor_id, summary)
          VALUES (${draft.storeId}, ${draft.id}, ${draft.parentId ?? null}::uuid, 'draft', ${draft.contractVersion},
                  ${draft.provenance.source}, ${draft.provenance.actorKind}, ${draft.provenance.actorId ?? null}, ${draft.provenance.summary ?? null})`.execute(tx);
        for (const [path, content] of Object.entries(draft.files)) {
          await sql`
            INSERT INTO theme_files (store_id, version_id, path, content, size, sha256)
            VALUES (${draft.storeId}, ${draft.id}, ${path}, ${content}, ${Buffer.byteLength(content, 'utf8')}, ${sha256Hex(content)})`.execute(tx);
        }
        for (const [path, bytes] of Object.entries(draft.binaries)) {
          await sql`
            INSERT INTO theme_binaries (store_id, version_id, path, content, size, sha256)
            VALUES (${draft.storeId}, ${draft.id}, ${path}, ${Buffer.from(bytes)}, ${bytes.byteLength}, ${sha256Hex(bytes)})`.execute(tx);
        }
      }),

    seal: (storeId, versionId, status, result) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql`
          UPDATE theme_versions SET status = ${status}, gate_result = ${JSON.stringify(result)}::jsonb
          WHERE store_id = ${storeId} AND id = ${versionId} AND status = 'draft'`.execute(tx);
        return (r.numAffectedRows ?? 0n) === 1n;
      }),

    files: (storeId, versionId) =>
      db.withStore(storeId, async (tx) => {
        const version = await sql`SELECT 1 FROM theme_versions WHERE store_id = ${storeId} AND id = ${versionId}`.execute(tx);
        if (version.rows.length === 0) return undefined;
        const r = await sql<{ path: string; content: string }>`
          SELECT path, content FROM theme_files WHERE store_id = ${storeId} AND version_id = ${versionId} ORDER BY path`.execute(tx);
        return Object.fromEntries(r.rows.map((row) => [row.path, row.content]));
      }),

    binaries: (storeId, versionId) =>
      db.withStore(storeId, async (tx) => {
        const version = await sql`SELECT 1 FROM theme_versions WHERE store_id = ${storeId} AND id = ${versionId}`.execute(tx);
        if (version.rows.length === 0) return undefined;
        const r = await sql<{ path: string; content: Buffer }>`
          SELECT path, content FROM theme_binaries WHERE store_id = ${storeId} AND version_id = ${versionId} ORDER BY path`.execute(tx);
        // A copy, not the driver's Buffer: it may be a view into a larger shared allocation.
        return Object.fromEntries(r.rows.map((row) => [row.path, new Uint8Array(row.content)]));
      }),

    publishedId: (storeId) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<{ id: string }>`SELECT id FROM theme_versions WHERE store_id = ${storeId} AND status = 'published'`.execute(tx);
        return r.rows[0]?.id;
      }),

    history: (storeId, limit) =>
      db.withStore(storeId, async (tx) => {
        const r = await sql<HistorySql>`
          SELECT id, status, source, actor_kind, actor_id, summary, created_at FROM theme_versions
          WHERE store_id = ${storeId} AND status <> 'draft'
          ORDER BY created_at DESC, id DESC LIMIT ${limit}`.execute(tx);
        return r.rows.map((row): VersionHistoryRow => ({
          id: row.id,
          status: row.status,
          createdAt: row.created_at,
          provenance: {
            source: VERSION_SOURCES.find((s) => s === row.source) ?? 'editor',
            actorKind: ACTOR_KINDS.find((k) => k === row.actor_kind) ?? 'system',
            actorId: row.actor_id ?? undefined,
            summary: row.summary ?? undefined,
          },
        }));
      }),
  };
}
