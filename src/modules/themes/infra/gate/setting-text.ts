// What a merchant types into a setting is theirs, like the store's products (spec 11.5 b10): the language
// check must not judge it. Every string a theme's setting values hold is collected here, from the template
// files and from `config/settings_data.json`, one value for both languages or one per language alike.
import type { GateTheme } from '../../application/gate/types.ts';
import { jsonOf, modelOf, type ThemeModel } from './theme-model.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown, into: Set<string>): void {
  if (typeof value === 'string') {
    if (value.trim() !== '') into.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) strings(item, into);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) strings(item, into);
  }
}

/** The `settings` of a section instance and of each of its blocks. */
function instanceStrings(instance: unknown, into: Set<string>): void {
  if (!isRecord(instance)) return;
  strings(instance['settings'], into);
  if (!isRecord(instance['blocks'])) return;
  for (const block of Object.values(instance['blocks'])) if (isRecord(block)) strings(block['settings'], into);
}

function collect(model: ThemeModel): Set<string> {
  const found = new Set<string>();
  for (const path of model.json.keys()) {
    if (!path.startsWith('templates/')) continue;
    const file = jsonOf(model, path);
    const sections = isRecord(file) ? file['sections'] : undefined;
    if (isRecord(sections)) for (const instance of Object.values(sections)) instanceStrings(instance, found);
  }
  const data = jsonOf(model, 'config/settings_data.json');
  const current = isRecord(data) ? data['current'] : undefined;
  if (isRecord(current)) {
    const { sections, ...theme } = current;
    strings(theme, found);
    if (isRecord(sections)) for (const instance of Object.values(sections)) instanceStrings(instance, found);
  }
  return found;
}

/** Every string the theme's saved setting values hold: the merchant's own words, in any language. */
export function settingStrings(theme: GateTheme): string[] {
  return [...collect(modelOf(theme))];
}
