// The presets of the base theme (design system section 5): a look as DATA that belongs to the platform, never to a
// stored theme. A preset holds the theme setting values and the home page's sections in order, nothing else, and no
// code. Applying one writes exactly `config/settings_data.json` and `templates/index.json` of the working draft.
import { z } from 'zod';
import type { ThemeEdit } from './editor/edit.ts';

/** Files a preset writes, and the only ones. */
export const PRESET_FILES = ['config/settings_data.json', 'templates/index.json'] as const;
/** The page whose sections a preset composes. */
export const PRESET_PAGE = 'index';
/** Where the shipped preset files live, relative to the themes folder. */
export const PRESET_DIR = 'base/presets';

const KEY = /^[A-Za-z0-9_-]{1,40}$/u;
const words = z.strictObject({ ar: z.string().min(1).max(300), en: z.string().min(1).max(300) });
const values = z.record(z.string().regex(KEY), z.unknown());
const block = z.strictObject({ id: z.string().regex(KEY), type: z.string().regex(KEY), settings: values });
const section = z.strictObject({ id: z.string().regex(KEY), type: z.string().regex(KEY), settings: values, blocks: z.array(block).max(50).optional() });

export const PresetFile = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/u),
  name: words,
  description: words,
  /** The kind of shop it suits (the catalogue groups cards by it). */
  category: z.string().regex(/^[a-z]{3,20}$/u),
  settings: values,
  home: z.strictObject({ sections: z.array(section).min(1).max(40) }),
});

export type Preset = z.infer<typeof PresetFile>;

/** Setting ids every preset must set, so applying one never leaves a value of the look it replaces. */
export const LOOK_SETTINGS = [
  'color_background', 'color_surface', 'color_text', 'color_muted', 'color_primary', 'color_on_primary', 'color_accent', 'color_border',
  'font_body', 'font_heading', 'font_ar', 'font_en', 'font_heading_family', 'radius', 'card_ratio', 'elevation', 'header_layout',
] as const;

/** A preset as the editor's own edit: the check and the write both go through the editor's code, so they cannot disagree. */
export function presetEdit(preset: Preset): ThemeEdit {
  return {
    theme: preset.settings,
    pages: [{ template: PRESET_PAGE, sections: preset.home.sections.map((s) => ({ id: s.id, type: s.type, settings: s.settings, ...(s.blocks === undefined ? {} : { blocks: s.blocks }) })) }],
  };
}

/** What the catalogue shows of a preset: the same shape as a ready theme's card. */
export function presetCard(preset: Preset): { readonly id: string; readonly name: Preset['name']; readonly description: Preset['description']; readonly category: string; readonly previewPath: string; readonly priceUnits: 0 } {
  return { id: preset.id, name: preset.name, description: preset.description, category: preset.category, previewPath: `/example-previews/${preset.id}/1/shot-ar.webp`, priceUnits: 0 };
}

/** The presets the platform ships, by id. The loader (infra) fills it at start. */
export interface PresetLibrary {
  list(): readonly Preset[];
  get(id: string): Preset | undefined;
}
