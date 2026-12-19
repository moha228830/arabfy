// The theme contract as the engine's facts take it. The composition root builds
// the same value from the themes module; here it comes from the contract file
// directly, and `satisfies` makes this a compile-time check that the contract's
// shape still fits what the facts need.
import {
  ALLOWED_FILTERS,
  ALLOWED_TAGS,
  FORM_TYPES,
  LIMITS,
  REQUIRED_FILES,
  REQUIRED_TEMPLATES,
  SETTING_TYPES,
  THEME_FOLDERS,
  THEME_OBJECTS,
} from '../../src/modules/themes/domain/contract.ts';
import type { ThemeContractView } from '../../src/modules/studio/infra/engine/facts.ts';

export const THEME_CONTRACT_VIEW = {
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
