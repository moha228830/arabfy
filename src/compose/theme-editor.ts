// The theme editor's routes (spec 13.4), composed: the head and preview address read from Postgres, the studio's
// job table for the build lock (THM-19), the memory of uploads waiting for a save. The working draft's save,
// publish and discard are not here yet: they plug in as `draft` when that step lands, and until then the screen
// can look, preview and take pictures, and the save answers `theme_editor.unavailable`.
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import type { CatalogService } from '../modules/catalog/index.ts';
import type { ContentService } from '../modules/content/index.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { createPreviewTokens } from '../modules/themes/application/preview-token.ts';
import { createEditorFacts, createEditorSuggestions } from './theme-editor-extras.ts';
import { createPostgresStoreTimeZone } from '../modules/themes/infra/postgres-store-time-zone.ts';
import { createThemeEditor, createUploadStage, type PresetLibrary, type ThemeEditorDraftPort, type ThemeEditorHeads } from '../modules/themes/index.ts';
import { themeEditorRoutes } from '../modules/themes/http/theme-editor-routes.ts';
import { createPostgresBuildJobActivity } from '../modules/themes/infra/postgres-build-job-activity.ts';
import { createPostgresEditorHeads } from '../modules/themes/infra/postgres-editor-heads.ts';
import { createPostgresEditorPreviews } from '../modules/themes/infra/postgres-editor-previews.ts';
import { createPostgresPreviewTokenStore } from '../modules/themes/infra/postgres-preview-tokens.ts';

export interface ThemeEditorComposition {
  readonly db: Database;
  readonly urls: UrlConfig;
  readonly clock: Clock;
  readonly draft?: ThemeEditorDraftPort;
  readonly heads?: ThemeEditorHeads;
  /** The presets of the base theme, for «apply a preset» on a store that already has a design. */
  readonly presets?: PresetLibrary;
  /** The data modules the approval window reads the AI's drafts from, and the way to name a member. */
  readonly catalog: CatalogService;
  readonly content: ContentService;
  readonly emailsOf: (accountIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

export function composeThemeEditor(input: ThemeEditorComposition): readonly RoutePlugin[] {
  const { db, urls, clock, draft, heads } = input;
  const editor = createThemeEditor({
    // The working draft's head when the studio is composed; the older stand-in (newest passed, else published) otherwise.
    heads: heads ?? createPostgresEditorHeads(db),
    previews: createPostgresEditorPreviews({ db, urls, tokens: createPreviewTokens({ store: createPostgresPreviewTokenStore(db), clock }) }),
    jobs: createPostgresBuildJobActivity(db),
    stage: createUploadStage({ clock }),
    ...(draft === undefined ? {} : { draft }),
    ...(input.presets === undefined ? {} : { presets: input.presets }),
    suggestions: createEditorSuggestions({ catalog: input.catalog, content: input.content }),
    facts: createEditorFacts({ timeZone: createPostgresStoreTimeZone(db), emailsOf: input.emailsOf }),
  });
  return [themeEditorRoutes({ editor })];
}
