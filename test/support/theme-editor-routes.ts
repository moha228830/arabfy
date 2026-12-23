// The theme editor's route plugin with a test double for its use case, for the generated route tests (TEN-4,
// SEC-3, PLT-1, PLT-3). What the routes do with the real editor is asked in test/themes/editor/routes.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import type { ThemeEditor } from '../../src/modules/themes/index.ts';
import { themeEditorRoutes } from '../../src/modules/themes/http/theme-editor-routes.ts';

const ID = '99999999-9999-4999-8999-999999999999';

const EDITOR_DOUBLE: ThemeEditor = {
  state: () => Promise.resolve({ base: { versionId: ID, kind: 'published', publishedId: ID }, locked: false, canSave: true, view: { pages: [], fixed: [], sectionTypes: [], theme: { groups: [], values: {} } } }),
  stageUpload: () => Promise.resolve({ path: 'assets/double-00000000.png', name: 'double-00000000.png', width: 1, height: 1, bytes: 1 }),
  preview: () => Promise.resolve({ origin: 'https://00000000000000000000--double.stores.test', expiresAt: new Date('2030-01-01T00:00:00.000Z') }),
  saveDraft: () => Promise.resolve({ versionId: ID, status: 'passed', problems: [] }),
  publish: () => Promise.resolve({ versionId: ID, approved: { products: 0, pages: 0, failed: 0 } }),
  discard: () => Promise.resolve(),
  history: () => Promise.resolve({ timeZone: 'UTC', items: [] }),
  restore: () => Promise.resolve({ versionId: ID, status: 'passed', problems: [] }),
  presets: () => [],
  applyPreset: () => Promise.resolve({ versionId: ID, status: 'passed', problems: [] }),
  changes: () => Promise.resolve({ versionId: null, summary: { changed: false, sections: { added: [], removed: [], reordered: [], hidden: [], shown: [] }, settings: { count: 0, names: [] }, images: { added: [], changed: [], removed: [] } }, suggested: { products: [], pages: [] } }),
};

export const THEME_EDITOR_ROUTE_PLUGINS: readonly RoutePlugin[] = [themeEditorRoutes({ editor: EDITOR_DOUBLE })];
