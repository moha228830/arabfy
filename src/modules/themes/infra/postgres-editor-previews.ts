// A preview address for a version of one store (spec 4.2, 11.4): a fresh token (20 hex characters, two hours,
// stored only as a hash) on the host `<token>--<store>.<stores domain>`. A version that is not this store's
// has no address.
import { sql } from 'kysely';
import type { Database } from '../../../kernel/db/index.ts';
import { previewOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { PreviewTokens } from '../application/preview-token.ts';
import type { ThemeEditorPreviews } from '../application/theme-editor/ports.ts';
import { AppError } from '../../../kernel/errors.ts';

export interface EditorPreviewsDeps {
  readonly db: Pick<Database, 'withStore'>;
  readonly tokens: PreviewTokens;
  readonly urls: UrlConfig;
}

export function createPostgresEditorPreviews({ db, tokens, urls }: EditorPreviewsDeps): ThemeEditorPreviews {
  return {
    async open(storeId, versionId) {
      const subdomain = await db.withStore(storeId, async (tx) => (await sql<{ subdomain: string }>`SELECT subdomain FROM current_store()`.execute(tx)).rows[0]?.subdomain);
      if (subdomain === undefined) return undefined;
      try {
        const { token, expiresAt } = await tokens.create({ storeId, versionId });
        return { origin: previewOrigin(urls, token, subdomain), expiresAt };
      } catch (error) {
        // `create` says "not found" for a version the store does not have.
        if (error instanceof AppError && error.kind === 'not_found') return undefined;
        throw error;
      }
    },
  };
}
