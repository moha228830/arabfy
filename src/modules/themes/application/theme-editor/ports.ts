// What the theme editor needs from the outside (spec 13.4, 11.4.1), declared here so the use case in
// service.ts knows nothing of Postgres, the gate or the preview host.
//
// The editor starts every edit from the head of the store's working draft, or from the published version when
// there is no draft, and carries that version as `base`. The save, the publish and the discard are the working
// draft's own use cases and are plugged in through `ThemeEditorDraftPort`: this module checks what an edit may
// change and who may ask, and leaves the version rules (the base comparison under the row lock, the gate, the
// move of the head) to whoever implements the port.
import type { Actor } from '../../../../kernel/actor.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { ThemeEdit } from '../../domain/editor/edit.ts';
import type { ThemeSource } from '../../domain/render-types.ts';
import type { ThemeBinaries } from '../../domain/theme-binaries.ts';

/** The version an edit starts from. */
export interface EditorHead {
  readonly versionId: string;
  /** `working`: the head of the working draft. `published`: there is no draft, so the live version is the start. */
  readonly kind: 'working' | 'published';
  readonly files: ThemeSource;
  /** The published version, if the store has one. */
  readonly publishedId?: string | undefined;
}

export interface ThemeEditorHeads {
  /** The head the editor should open on, or undefined when the store has no theme version at all. */
  head(storeId: string): Promise<EditorHead | undefined>;
}

export interface EditorPreviewAddress {
  /** The origin of the preview host for this version, e.g. `https://<token>--<store>.stores.example`. No path. */
  readonly origin: string;
  readonly expiresAt: Date;
}

export interface ThemeEditorPreviews {
  /** A preview address for one version of the store; undefined when the store has no such version. */
  open(storeId: string, versionId: string): Promise<EditorPreviewAddress | undefined>;
}

/** The studio's table of jobs, as the editor sees it (THM-19). */
export interface EditorBuildActivity {
  hasActiveJob(storeId: string): Promise<boolean>;
}

export interface DraftSaveInput {
  readonly storeId: string;
  /** The version the edit started from (`base`). The implementation compares it with the head under the store's lock. */
  readonly base: string;
  /** Already checked against the base version's schemas. */
  readonly edit: ThemeEdit;
  /** The pictures the edit refers to, by `assets/<name>`: to be stored with the new version. */
  readonly uploads: ThemeBinaries;
}

export type DraftSaveResult =
  | { readonly ok: true; readonly versionId: string; readonly status: 'passed' | 'failed'; readonly problems: readonly GateProblem[] }
  /** The head is no longer `base`: someone else saved first. Nothing was written. */
  | { readonly ok: false; readonly reason: 'draft_moved' };

export type DraftPublishResult =
  | { readonly ok: true; readonly versionId: string }
  | { readonly ok: false; readonly reason: 'draft_moved' | 'nothing_to_publish' }
  | { readonly ok: false; readonly reason: 'recheck_failed'; readonly problems: readonly GateProblem[] };

export interface ThemeEditorDraftPort {
  saveDraft(actor: Actor, input: DraftSaveInput): Promise<DraftSaveResult>;
  /** Publishes the working draft's head, which must still be `versionId`. */
  publish(actor: Actor, input: { readonly versionId: string }): Promise<DraftPublishResult>;
  /** Empties the working draft; the published version is untouched. */
  discard(actor: Actor): Promise<void>;
}
