// Starting a store from a ready theme (spec 12.1, THM-9): copy the shipped theme,
// write the merchant's choices into its settings through the fixed allow-list,
// run the full gate, publish it as the store's first version. No model is
// involved. A store that already has a published theme is refused.
import { z } from 'zod';
import { AppError } from '../../../kernel/errors.ts';
import { STARTER_THEMES } from '../domain/starter-catalog.ts';
import { checkChoices, settingsFor } from '../domain/starter-choices.ts';
import type { ApplyStarterInput, ApplyStarterResult, Starters } from '../domain/starters.ts';
import type { GateTheme } from './gate/types.ts';
import type { ThemePublisher } from './publish.ts';
import type { ThemeVersions } from './save-version.ts';

const SETTINGS_FILE = 'config/settings_data.json';
const SettingsData = z.looseObject({ current: z.record(z.string(), z.unknown()).optional() });

export interface StarterCatalog {
  /** The shipped theme with this id, or undefined when it is not a ready theme. */
  load(id: string): Promise<GateTheme | undefined>;
}

export interface StartersDeps {
  readonly catalog: StarterCatalog;
  readonly versions: Pick<ThemeVersions, 'save' | 'publishedId'>;
  readonly publisher: Pick<ThemePublisher, 'publish'>;
  /** Called with what happened, for the audit log and for a gate failure (a bug in a shipped theme). */
  readonly log?: (event: 'started' | 'gate_failed' | 'publish_failed', details: Readonly<Record<string, unknown>>) => void;
}

/** The theme's settings file with the choices set in `current`; every other file is left as it is. */
function withSettings(theme: GateTheme, settings: Readonly<Record<string, string>>): GateTheme {
  const text = theme.files[SETTINGS_FILE];
  if (text === undefined) throw new AppError('internal', 'starter.no_settings_file');
  const data = SettingsData.parse(JSON.parse(text));
  const next = { ...data, current: { ...data.current, ...settings } };
  return { ...theme, files: { ...theme.files, [SETTINGS_FILE]: `${JSON.stringify(next, null, 2)}\n` } };
}

export function createStarters(deps: StartersDeps): Starters {
  const log = deps.log ?? ((): void => undefined);
  return {
    list: () => STARTER_THEMES,
    async applyStarter(input: ApplyStarterInput): Promise<ApplyStarterResult> {
      if (!STARTER_THEMES.some((s) => s.id === input.starterId)) return { ok: false, reason: 'unknown_starter' };
      const problems = checkChoices(input.choices);
      if (problems.length > 0) throw new AppError('invalid', 'starter.invalid_choices', { details: { problems } });
      const shipped = await deps.catalog.load(input.starterId);
      if (shipped === undefined) return { ok: false, reason: 'unknown_starter' };
      if ((await deps.versions.publishedId(input.storeId)) !== undefined) return { ok: false, reason: 'store_has_theme' };

      const saved = await deps.versions.save({ storeId: input.storeId, theme: withSettings(shipped, settingsFor(input.choices)) });
      if (saved.status !== 'passed') {
        log('gate_failed', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, checks: saved.result.checks.filter((c) => c.outcome === 'fail').map((c) => c.id) });
        return { ok: false, reason: 'gate_failed' };
      }
      // The gate takes a while: another start may have published meanwhile. Never supersede it.
      if ((await deps.versions.publishedId(input.storeId)) !== undefined) return { ok: false, reason: 'store_has_theme' };
      const published = await deps.publisher.publish(input.storeId, saved.versionId);
      if (!published.ok) {
        log('publish_failed', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, reason: published.reason });
        return { ok: false, reason: published.reason === 'conflict' ? 'store_has_theme' : 'gate_failed' };
      }
      log('started', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, actor: input.actor });
      return { ok: true, themeVersionId: saved.versionId };
    },
  };
}
