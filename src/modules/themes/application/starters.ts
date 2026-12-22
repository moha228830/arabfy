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
import type { WorkingDraft } from './working-draft.ts';

const SETTINGS_FILE = 'config/settings_data.json';
const SettingsData = z.looseObject({ current: z.record(z.string(), z.unknown()).optional() });

export interface StarterCatalog {
  /** The shipped theme with this id, or undefined when it is not a ready theme. */
  load(id: string): Promise<GateTheme | undefined>;
}

export interface StartersDeps {
  readonly catalog: StarterCatalog;
  /** The working draft: a ready theme is a version on top of its head like any other edit (spec 11.4.1). */
  readonly drafts: Pick<WorkingDraft, 'head' | 'saveOnto' | 'publish'>;
  /** Called with what happened, for the audit log and for a gate failure (a bug in a shipped theme). */
  readonly log?: (event: 'started' | 'gate_failed' | 'publish_failed' | 'draft_moved', details: Readonly<Record<string, unknown>>) => void;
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
      // The head the merchant sees now: the new theme goes on top of it, so nothing waiting there is overwritten silently.
      const head = await deps.drafts.head(input.storeId);
      // A live store's design is replaced by a draft only after the merchant was told so (spec 11.4.1): before the gate spends a minute.
      if (head?.publishedId !== undefined && input.confirmReplace !== true) return { ok: false, reason: 'confirm_required' };
      const saved = await deps.drafts.saveOnto(input.storeId, head?.versionId, withSettings(shipped, settingsFor(input.choices)), {
        source: 'starter',
        actorKind: 'owner',
        actorId: input.actor.id,
        summary: input.starterId,
      });
      if (!saved.ok) {
        log('draft_moved', { storeId: input.storeId, starterId: input.starterId });
        return { ok: false, reason: 'draft_moved' };
      }
      if (saved.status !== 'passed') {
        log('gate_failed', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, problems: saved.problems.map((p) => p.code) });
        return { ok: false, reason: 'gate_failed' };
      }
      // A store that has nothing live yet goes live with its first theme (the merchant started it to have a shop).
      // A store that is live gets a working draft only: the live theme changes when the merchant publishes.
      let published = false;
      if (head?.publishedId === undefined) {
        const result = await deps.drafts.publish(input.storeId, saved.versionId);
        published = result.ok;
        if (!result.ok) {
          log('publish_failed', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, reason: result.reason });
          return { ok: false, reason: result.reason === 'draft_moved' ? 'draft_moved' : 'gate_failed' };
        }
      }
      log('started', { storeId: input.storeId, starterId: input.starterId, versionId: saved.versionId, actor: input.actor, published });
      return { ok: true, themeVersionId: saved.versionId, published };
    },
  };
}
