// Applying a preset to a theme's files (design system section 5): the preset's values go in through the editor's own
// `applyEdit`, so what is written is exactly what the editor writes (`config/settings_data.json` and
// `templates/index.json`), values merge into what the store has (its logo, names, hours, WhatsApp number and its header and
// footer stay), and nothing else in the theme is touched.
import { applyEdit } from '../domain/editor/edit.ts';
import type { ThemeSource } from '../domain/render-types.ts';
import { PRESET_FILES, presetEdit, type Preset } from '../domain/presets.ts';

/** `files` with the preset's two files rewritten; every other file is the same string it was. */
export function withPreset(files: ThemeSource, preset: Preset): ThemeSource {
  const written = applyEdit(files, presetEdit(preset), { assetVersionId: '00000000-0000-4000-8000-000000000000' });
  const next: Record<string, string> = { ...files };
  for (const path of PRESET_FILES) {
    const text = written[path];
    if (text !== undefined) next[path] = text;
  }
  return next;
}

/** The line the history carries for a version made from a preset. */
export function presetHistoryLine(preset: Preset): string {
  return `preset:${preset.id}`;
}
