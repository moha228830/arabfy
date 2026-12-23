// What makes a preset fit to ship: every value is one the base theme's own schemas accept (so an unknown setting
// id, an unknown section type or a value of the wrong kind is named here, at start or in a test, never at render
// time), it sets the whole look, and its palette reads (WCAG AA).
import { checkEdit } from './editor/edit.ts';
import { contrastRatio, isHexColour } from './colour.ts';
import type { ThemeSource } from './render-types.ts';
import { LOOK_SETTINGS, PRESET_PAGE, presetEdit, type Preset } from './presets.ts';

const AA = 4.5;

/** Pairs of palette settings that must reach AA: text on the page and on cards, quiet text, the button, the sale price. */
const PAIRS: readonly (readonly [string, string])[] = [
  ['color_text', 'color_background'], ['color_text', 'color_surface'], ['color_muted', 'color_background'], ['color_muted', 'color_surface'],
  ['color_on_primary', 'color_primary'], ['color_accent', 'color_background'], ['color_accent', 'color_surface'],
];

/** One English line per problem; empty when the preset is fit to ship against `base`. */
export function checkPreset(preset: Preset, base: ThemeSource): readonly string[] {
  const out: string[] = [];
  const at = (path: string, code: string): void => void out.push(`preset ${preset.id}: ${code} at ${path}`);
  for (const id of LOOK_SETTINGS) if (!Object.hasOwn(preset.settings, id)) at(`settings.${id}`, 'missing look setting');
  for (const problem of checkEdit(base, presetEdit(preset), { assets: new Set() })) at(problem.path, problem.code);
  const ids = preset.home.sections.map((s) => s.id);
  if (new Set(ids).size !== ids.length) at(`pages.${PRESET_PAGE}`, 'duplicate section id');
  for (const [front, back] of PAIRS) {
    const a = preset.settings[front];
    const b = preset.settings[back];
    if (typeof a !== 'string' || typeof b !== 'string' || !isHexColour(a) || !isHexColour(b)) continue;
    const ratio = contrastRatio(a, b);
    if (ratio < AA) at(`settings.${front}/${back}`, `contrast ${String(Math.round(ratio * 100) / 100)} is below ${String(AA)}`);
  }
  return out;
}
