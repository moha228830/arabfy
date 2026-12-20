// The theme editor's save (spec 11.4): the merchant edits settings and sections
// without the model, and each save is a new version through the gate. "The
// editor is read-only while a build job runs on the store": a job builds on
// the version it started from, so a version slipped in beside it would be one
// the job never saw. The refusal comes before anything is written or gated.
//
// The lock is on this path only. The build job's own saves go through
// `createThemeVersions` directly and are never refused.
import type { SaveVersionInput, SavedVersion, ThemeVersions } from './save-version.ts';

/** What the studio's job table says about a store, read through a port so themes never imports studio. */
export interface BuildJobActivity {
  /** True while the store has a job that is queued, running, waiting for an answer, gating or repairing. */
  hasActiveJob(storeId: string): Promise<boolean>;
}

export type EditorSaveResult =
  | { readonly ok: true; readonly saved: SavedVersion }
  | { readonly ok: false; readonly reason: 'build_running' };

export interface ThemeEditorSave {
  save(input: SaveVersionInput): Promise<EditorSaveResult>;
}

export interface ThemeEditorSaveDeps {
  readonly versions: Pick<ThemeVersions, 'save'>;
  readonly jobs: BuildJobActivity;
}

export function createThemeEditorSave(deps: ThemeEditorSaveDeps): ThemeEditorSave {
  return {
    async save(input) {
      if (await deps.jobs.hasActiveJob(input.storeId)) return { ok: false, reason: 'build_running' };
      return { ok: true, saved: await deps.versions.save(input) };
    },
  };
}
