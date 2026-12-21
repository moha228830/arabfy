// The version the theme editor starts from, read through the app role with row level security (spec 11.4.1).
// Until the working draft has its own pointer in `theme_state`, the head is the newest `passed` version (a
// saved version waiting to be published), and when none waits, the published one. Only passed or published
// versions are ever a start: a failed or unfinished draft is never what the merchant edits.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import type { EditorHead, ThemeEditorHeads } from '../application/theme-editor/ports.ts';

interface Row {
  readonly id: string;
  readonly status: string;
}

export function createPostgresEditorHeads(db: Pick<Database, 'withStore'>): ThemeEditorHeads {
  return {
    head: (storeId) =>
      db.withStore(storeId, async (tx): Promise<EditorHead | undefined> => {
        const published = (await sql<Row>`SELECT id, status FROM theme_versions WHERE store_id = ${storeId} AND status = 'published'`.execute(tx)).rows[0];
        // `id` is a v7 uuid: it orders like time, and says which of two saves in one instant came last.
        const waiting = (
          await sql<Row>`SELECT id, status FROM theme_versions WHERE store_id = ${storeId} AND status = 'passed' ORDER BY created_at DESC, id DESC LIMIT 1`.execute(tx)
        ).rows[0];
        const chosen = waiting ?? published;
        if (chosen === undefined) return undefined;
        const files = await sql<{ path: string; content: string }>`
          SELECT path, content FROM theme_files WHERE store_id = ${storeId} AND version_id = ${chosen.id} ORDER BY path`.execute(tx);
        return {
          versionId: chosen.id,
          kind: waiting === undefined ? 'published' : 'working',
          files: Object.fromEntries(files.rows.map((row) => [row.path, row.content])),
          publishedId: published?.id,
        };
      }),
  };
}
