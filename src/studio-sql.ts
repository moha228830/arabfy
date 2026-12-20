// The editor's reads and writes that no module owns alone (spec 13.3): the versions a store's
// merchant is offered with the words of the job that made each, and keeping a preview token
// alive. Both are plain SQL over tables of the themes and the studio, so they are joined here,
// in a composition file, rather than one module reaching into the other's tables.
import { sql } from 'kysely';
import type { Clock } from './kernel/clock.ts';
import type { Database } from './kernel/db/index.ts';
import type { VersionRow } from './modules/compat/index.ts';
import { hashPreviewToken } from './modules/themes/application/preview-token.ts';
import { LIMITS } from './modules/themes/index.ts';
import { ATTACHMENTS_MARK } from './modules/studio/index.ts';

/** The versions of the page's history list: enough to go back through, not a museum. */
const VERSION_LIMIT = 50;

interface VersionSqlRow {
  readonly id: string;
  readonly status: 'passed' | 'published' | 'superseded';
  readonly created_at: Date;
  readonly request: string | null;
  readonly files: string | null;
}

/** A job's words without the text of the files he attached: the history shows what he asked. */
function labelOf(request: string | null): string | undefined {
  if (request === null) return undefined;
  const at = request.indexOf(`\n\n${ATTACHMENTS_MARK}`);
  const text = (at === -1 ? request : request.slice(0, at)).trim();
  return text === '' ? undefined : text;
}

export function listVersions(db: Pick<Database, 'withStore'>, storeId: string): Promise<readonly VersionRow[]> {
  return db.withStore(storeId, async (tx) => {
    const result = await sql<VersionSqlRow>`
      SELECT v.id, v.status, v.created_at, j.request,
             (SELECT count(*)::text FROM job_events e
               WHERE e.store_id = j.store_id AND e.job_id = j.id AND e.kind = 'step' AND e.payload ? 'file') AS files
      FROM theme_versions v
      LEFT JOIN build_jobs j ON j.store_id = v.store_id AND j.result_theme_version_id = v.id
      WHERE v.store_id = ${storeId} AND v.status IN ('passed', 'published', 'superseded')
      ORDER BY v.created_at DESC, v.id DESC
      LIMIT ${VERSION_LIMIT}`.execute(tx);
    return result.rows.map((row) => ({
      id: row.id,
      status: row.status,
      at: row.created_at,
      label: labelOf(row.request),
      changedFiles: row.files === null ? undefined : Number(row.files),
    }));
  });
}

/** Pushes the token's expiry a full lifetime from now; false when the token is gone or already over. */
export function renewPreviewToken(db: Pick<Database, 'withStore'>, clock: Clock): (storeId: string, token: string) => Promise<boolean> {
  return (storeId, token) =>
    db.withStore(storeId, async (tx) => {
      const now = clock.now();
      const until = new Date(now.getTime() + LIMITS.previewTokenTtlMs);
      const result = await sql`
        UPDATE preview_tokens SET expires_at = ${until}
        WHERE store_id = ${storeId} AND token_hash = ${hashPreviewToken(token)} AND expires_at > ${now}`.execute(tx);
      return (result.numAffectedRows ?? 0n) === 1n;
    });
}
