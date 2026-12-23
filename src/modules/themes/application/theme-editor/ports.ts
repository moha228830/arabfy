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
import type { Provenance, VersionSource } from '../../domain/provenance.ts';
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

/** One version's files and pictures, as the approval window compares them. */
export interface EditorVersion {
  readonly files: ThemeSource;
  readonly binaries: ThemeBinaries;
}

export interface ThemeEditorHeads {
  /** The head the editor should open on, or undefined when the store has no theme version at all. */
  head(storeId: string): Promise<EditorHead | undefined>;
  /** Any version of the store, for the approval window's comparison; absent where it cannot be read, and the window is then unavailable. */
  version?(storeId: string, versionId: string): Promise<EditorVersion | undefined>;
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
  /** How the version is recorded in the history; absent: an edit of the editor. A preset names itself here. */
  readonly provenance?: { readonly source: VersionSource; readonly summary: string };
}

export type DraftSaveResult =
  | { readonly ok: true; readonly versionId: string; readonly status: 'passed' | 'failed'; readonly problems: readonly GateProblem[] }
  /** The head is no longer `base`: someone else saved first. Nothing was written. */
  | { readonly ok: false; readonly reason: 'draft_moved' };

export type DraftPublishResult =
  | { readonly ok: true; readonly versionId: string }
  | { readonly ok: false; readonly reason: 'draft_moved' | 'nothing_to_publish' }
  | { readonly ok: false; readonly reason: 'recheck_failed'; readonly problems: readonly GateProblem[] };

/** One row of the store's history: every version, whatever became of it, newest first. */
export interface EditorHistoryEntry {
  readonly id: string;
  readonly status: 'draft' | 'passed' | 'failed' | 'published' | 'superseded';
  readonly createdAt: Date;
  readonly provenance: Provenance;
  /** The working draft's head. */
  readonly working: boolean;
}

export type DraftRestoreResult =
  | { readonly ok: true; readonly versionId: string; readonly status: 'passed' | 'failed'; readonly problems: readonly GateProblem[] }
  /** `draft_moved`: the head is no longer `base`. `not_found`: that version is gone, or never passed the gate. */
  | { readonly ok: false; readonly reason: 'draft_moved' | 'not_found' };

/** What the AI left as drafts in the store's data, for the merchant to approve together with the design. */
export interface SuggestedProduct {
  readonly id: string;
  readonly titleAr: string;
  readonly titleEn: string;
}
export interface SuggestedPage {
  readonly handle: string;
  readonly titleAr: string;
  readonly titleEn: string;
}
export interface EditorSuggested {
  readonly products: readonly SuggestedProduct[];
  readonly pages: readonly SuggestedPage[];
}
export interface ApprovedSuggestions {
  readonly products: number;
  readonly pages: number;
  /** Asked for and not approved: gone, no longer a draft, or refused by its own module's rules. */
  readonly failed: number;
}

/** The AI's draft products and pages, through the catalog's and the content's own operations (never a table of its own). */
export interface EditorSuggestions {
  /** Only what this actor may approve: a member who cannot publish products is not shown product suggestions. */
  list(actor: Actor): Promise<EditorSuggested>;
  approve(actor: Actor, input: { readonly products: readonly string[]; readonly pages: readonly string[] }): Promise<ApprovedSuggestions>;
}

/** Facts the history screen needs that are not the theme's: the store's clock and who a staff member is. */
export interface EditorFacts {
  timeZone(storeId: string): Promise<string>;
  /** A label for each account that is a member, by id; absent for an id it does not know. Asked only when the actor may see them. */
  labels(storeId: string, accountIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface ThemeEditorDraftPort {
  saveDraft(actor: Actor, input: DraftSaveInput): Promise<DraftSaveResult>;
  /** Publishes the working draft's head, which must still be `versionId`. */
  publish(actor: Actor, input: { readonly versionId: string }): Promise<DraftPublishResult>;
  /** Empties the working draft; the published version is untouched. */
  discard(actor: Actor): Promise<void>;
  history(actor: Actor): Promise<readonly EditorHistoryEntry[]>;
  /** A new working draft copied from an old version, on top of `base` (compared under the store's lock). Never publishes. */
  restore(actor: Actor, input: { readonly versionId: string; readonly base: string }): Promise<DraftRestoreResult>;
}
