// What the preset tests share: the six presets as the platform loads them, and each one as the theme a store gets
// (the base theme with the preset applied), as files and as a gate input.
import { join } from 'node:path';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { withPreset } from '../../src/modules/themes/application/presets.ts';
import type { Preset } from '../../src/modules/themes/domain/presets.ts';
import { readThemeDirectory } from '../../src/modules/themes/infra/gate/theme-directory.ts';
import { loadPresets } from '../../src/modules/themes/infra/presets/folder-presets.ts';
import { THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';

export const PRESET_IDS = ['souq', 'atelier', 'maison', 'volt', 'flora', 'mataam'] as const;

export interface PresetTheme {
  readonly preset: Preset;
  readonly input: GateInput;
}

let loaded: Promise<readonly PresetTheme[]> | undefined;

/** The six presets, each as the theme a store would get. Read once per test file. */
export function presetThemes(): Promise<readonly PresetTheme[]> {
  loaded ??= (async () => {
    const [library, base] = await Promise.all([loadPresets({ themesDir: THEMES_DIR }), readThemeDirectory(join(THEMES_DIR, 'base'))]);
    return PRESET_IDS.map((id): PresetTheme => {
      const preset = library.get(id);
      if (preset === undefined) throw new Error(`no preset ${id}`);
      return { preset, input: { ...base, files: withPreset(base.files, preset) } };
    });
  })();
  return loaded;
}
