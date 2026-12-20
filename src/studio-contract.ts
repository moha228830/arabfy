// The theme contract as the build engine's facts take it (spec 11.2, 12.4): one value built from
// the themes module, so what the engine is told a theme may contain is what the gate enforces.
import type { ThemeContractView } from './modules/studio/infra/engine/facts.ts';
import { ALLOWED_FILTERS, ALLOWED_TAGS, FORM_TYPES, LIMITS, REQUIRED_FILES, REQUIRED_TEMPLATES, SETTING_TYPES, THEME_FOLDERS, THEME_OBJECTS } from './modules/themes/index.ts';

export const theme = {
  folders: THEME_FOLDERS,
  requiredFiles: REQUIRED_FILES,
  requiredTemplates: REQUIRED_TEMPLATES,
  tags: ALLOWED_TAGS,
  filters: ALLOWED_FILTERS,
  objects: THEME_OBJECTS,
  settingTypes: SETTING_TYPES,
  formTypes: FORM_TYPES,
  limits: LIMITS,
} satisfies ThemeContractView;
