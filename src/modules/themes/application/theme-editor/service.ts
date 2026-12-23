// The theme editor's use cases (spec 13.4, 11.4.1): read what the merchant can edit, take an uploaded
// picture, open a preview address, and hand an edit to the working draft. Every call is judged by the actor's
// scopes first (read_themes to look, write_themes to change), and a change is refused while a build job runs
// on the store (THM-19). An edit is checked against the base version's own schemas before anyone saves it, so
// what reaches the draft port is only values the theme says it accepts.
import { AppError } from '../../../../kernel/errors.ts';
import { requireScope, type Actor } from '../../../../kernel/actor.ts';
import { LIMITS } from '../../domain/contract.ts';
import { checkEdit, type ThemeEdit } from '../../domain/editor/edit.ts';
import { summarizeChanges, type ChangeSummary } from '../../domain/editor/changes.ts';
import { checkThemeImage } from '../../domain/editor/image.ts';
import { buildEditorView, type EditorView } from '../../domain/editor/view.ts';
import { presetCard } from '../../domain/preset-look.ts';
import { presetEdit, type PresetLibrary } from '../../domain/presets.ts';
import { presetHistoryLine } from '../presets.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { VersionActorKind, VersionSource } from '../../domain/provenance.ts';
import type { ApprovedSuggestions, DraftPublishResult, EditorBuildActivity, EditorFacts, EditorHead, EditorPreviewAddress, EditorSuggested, EditorSuggestions, ThemeEditorDraftPort, ThemeEditorHeads, ThemeEditorPreviews } from './ports.ts';
import type { UploadStage } from './upload-stage.ts';

/** The most bytes an upload's body may have: the picture limit, and a little over so a picture just over it is told why. */
export const UPLOAD_BODY_LIMIT = LIMITS.imageFileBytes + 4096;

export interface EditorState {
  readonly base: { readonly versionId: string; readonly kind: EditorHead['kind']; readonly publishedId: string | null };
  /** A build job is running: the editor shows everything and changes nothing. */
  readonly locked: boolean;
  /** The working-draft use cases are plugged in: without them the screen can look and preview but not save. */
  readonly canSave: boolean;
  readonly view: EditorView;
}

export interface StagedUpload {
  readonly path: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly bytes: number;
}

export interface SavedDraft {
  readonly versionId: string;
  readonly status: 'passed' | 'failed';
  readonly problems: readonly GateProblem[];
}

/** One row of the history the screen draws: who and how are facts, the words for them are the screen's. */
export interface HistoryItem {
  readonly id: string;
  readonly status: 'draft' | 'passed' | 'failed' | 'published' | 'superseded';
  readonly createdAt: string;
  readonly source: VersionSource;
  readonly actorKind: VersionActorKind;
  /** The caller made it: the screen says «تعديلك», not a name. */
  readonly mine: boolean;
  /** Who a staff member is, given only to the owner (an address is not for a colleague to read). */
  readonly actorLabel: string | null;
  readonly summary: string | null;
  /** The working draft's head. */
  readonly working: boolean;
  /** The live version. */
  readonly live: boolean;
}

export interface History {
  readonly timeZone: string;
  readonly items: readonly HistoryItem[];
}

export interface ChangesView {
  /** The working draft's head, which a publish names; absent when there is no draft. */
  readonly versionId: string | null;
  readonly summary: ChangeSummary;
  readonly suggested: EditorSuggested;
}

export interface PublishInput {
  readonly versionId: string;
  /** The AI's draft products (by id) and pages (by handle) the merchant chose to approve with the design. */
  readonly approve?: { readonly products: readonly string[]; readonly pages: readonly string[] } | undefined;
}

export interface Published {
  readonly versionId: string;
  readonly approved: ApprovedSuggestions;
}

export interface ThemeEditor {
  state(actor: Actor): Promise<EditorState>;
  stageUpload(actor: Actor, file: { readonly bytes: Uint8Array; readonly filename: string }): Promise<StagedUpload>;
  preview(actor: Actor, versionId: string): Promise<EditorPreviewAddress>;
  saveDraft(actor: Actor, input: { readonly base: string; readonly edit: ThemeEdit }): Promise<SavedDraft>;
  publish(actor: Actor, input: PublishInput): Promise<Published>;
  discard(actor: Actor): Promise<void>;
  history(actor: Actor): Promise<History>;
  restore(actor: Actor, input: { readonly versionId: string; readonly base: string }): Promise<SavedDraft>;
  changes(actor: Actor): Promise<ChangesView>;
  /** The presets a store may apply (design system section 5), in the order they are shown. */
  presets(actor: Actor): readonly ReturnType<typeof presetCard>[];
  /** The preset's values as a new working draft on top of `base`: two files, through the same save as any edit. Never publishes. */
  applyPreset(actor: Actor, input: { readonly base: string; readonly preset: string }): Promise<SavedDraft>;
}

export interface ThemeEditorDeps {
  readonly heads: ThemeEditorHeads;
  readonly previews: ThemeEditorPreviews;
  readonly jobs: EditorBuildActivity;
  readonly stage: UploadStage;
  /** The working draft's save, publish and discard. Absent until that step is plugged in. */
  readonly draft?: ThemeEditorDraftPort;
  /** The AI's draft products and pages, to approve with the design. Absent: the window shows only the design. */
  readonly suggestions?: EditorSuggestions;
  /** The presets of the base theme. Absent: the store cannot apply one. */
  readonly presets?: PresetLibrary;
  /** The store's clock and its members' labels, for the history. Absent: the history is in UTC and names no one. */
  readonly facts?: EditorFacts;
}

const NOTHING_APPROVED: ApprovedSuggestions = { products: 0, pages: 0, failed: 0 };
const NOTHING_SUGGESTED: EditorSuggested = { products: [], pages: [] };

export function createThemeEditor(deps: ThemeEditorDeps): ThemeEditor {
  async function headOf(storeId: string): Promise<EditorHead> {
    const head = await deps.heads.head(storeId);
    if (head === undefined) throw new AppError('not_found', 'theme_editor.no_theme');
    return head;
  }

  /** A change goes through only with the port plugged in and no build job on the store. */
  async function changing(actor: Actor): Promise<ThemeEditorDraftPort> {
    requireScope(actor, actor.storeId, 'write_themes');
    if (deps.draft === undefined) throw new AppError('unavailable', 'theme_editor.unavailable');
    if (await deps.jobs.hasActiveJob(actor.storeId)) throw new AppError('conflict', 'theme.editor_locked');
    return deps.draft;
  }

  return {
    async state(actor) {
      requireScope(actor, actor.storeId, 'read_themes');
      const head = await headOf(actor.storeId);
      return {
        base: { versionId: head.versionId, kind: head.kind, publishedId: head.publishedId ?? null },
        locked: await deps.jobs.hasActiveJob(actor.storeId),
        canSave: deps.draft !== undefined,
        view: buildEditorView(head.files),
      };
    },

    stageUpload(actor, file) {
      requireScope(actor, actor.storeId, 'write_themes');
      const checked = checkThemeImage(file);
      if (!checked.ok) throw new AppError('invalid', checked.code);
      deps.stage.put(actor.storeId, { path: checked.path, bytes: file.bytes });
      return Promise.resolve({ path: checked.path, name: checked.name, width: checked.width, height: checked.height, bytes: file.bytes.length });
    },

    async preview(actor, versionId) {
      requireScope(actor, actor.storeId, 'read_themes');
      const address = await deps.previews.open(actor.storeId, versionId);
      if (address === undefined) throw new AppError('not_found', 'theme_editor.version_not_found');
      return address;
    },

    async saveDraft(actor, input) {
      const port = await changing(actor);
      const head = await headOf(actor.storeId);
      // The cheap early refusal; the port compares again under the store's lock, which is the one that counts.
      if (head.versionId !== input.base) throw new AppError('conflict', 'theme.draft_moved');
      const problems = checkEdit(head.files, input.edit, { assets: deps.stage.paths(actor.storeId) });
      if (problems.length > 0) throw new AppError('invalid', 'theme_editor.edit_invalid', { details: { problems } });
      const named = namedAssets(input.edit);
      const result = await port.saveDraft(actor, { storeId: actor.storeId, base: input.base, edit: input.edit, uploads: deps.stage.take(actor.storeId, named) });
      if (!result.ok) throw new AppError('conflict', 'theme.draft_moved');
      return { versionId: result.versionId, status: result.status, problems: result.problems };
    },

    async publish(actor, input) {
      const port = await changing(actor);
      const result = await port.publish(actor, { versionId: input.versionId });
      if (!result.ok) throw refusal(result);
      return { versionId: result.versionId, approved: await approving(actor, input.approve) };
    },

    async discard(actor) {
      const port = await changing(actor);
      await port.discard(actor);
    },

    async history(actor) {
      requireScope(actor, actor.storeId, 'read_themes');
      if (deps.draft === undefined) throw new AppError('unavailable', 'theme_editor.unavailable');
      const entries = await deps.draft.history(actor);
      const staff = actor.kind === 'owner' ? [...new Set(entries.filter((e) => e.provenance.actorKind === 'staff' && e.provenance.actorId !== undefined).map((e) => e.provenance.actorId ?? ''))] : [];
      const labels = deps.facts === undefined || staff.length === 0 ? new Map<string, string>() : await deps.facts.labels(actor.storeId, staff);
      return {
        timeZone: (await deps.facts?.timeZone(actor.storeId)) ?? 'UTC',
        items: entries.map((entry): HistoryItem => ({
          id: entry.id,
          status: entry.status,
          createdAt: entry.createdAt.toISOString(),
          source: entry.provenance.source,
          actorKind: entry.provenance.actorKind,
          mine: entry.provenance.actorId === actor.id && entry.provenance.actorKind !== 'ai_job',
          actorLabel: entry.provenance.actorId === undefined ? null : (labels.get(entry.provenance.actorId) ?? null),
          summary: entry.provenance.summary ?? null,
          working: entry.working,
          live: entry.status === 'published',
        })),
      };
    },

    async restore(actor, input) {
      const port = await changing(actor);
      const head = await headOf(actor.storeId);
      // The cheap early refusal; the port holds the restore to the same base under the store's lock.
      if (head.versionId !== input.base) throw new AppError('conflict', 'theme.draft_moved');
      const result = await port.restore(actor, input);
      if (!result.ok) throw result.reason === 'draft_moved' ? new AppError('conflict', 'theme.draft_moved') : new AppError('not_found', 'theme_editor.version_not_found');
      return { versionId: result.versionId, status: result.status, problems: result.problems };
    },

    presets(actor) {
      requireScope(actor, actor.storeId, 'read_themes');
      return (deps.presets?.list() ?? []).map(presetCard);
    },

    async applyPreset(actor, input) {
      const port = await changing(actor);
      const preset = deps.presets?.get(input.preset);
      if (preset === undefined) throw new AppError('not_found', 'theme_editor.preset_not_found');
      const head = await headOf(actor.storeId);
      // The cheap early refusal; the port compares again under the store's lock, which is the one that counts.
      if (head.versionId !== input.base) throw new AppError('conflict', 'theme.draft_moved');
      const edit = presetEdit(preset);
      // A store whose design lacks a section or a setting the preset uses is told so, never half-written.
      const problems = checkEdit(head.files, edit, { assets: new Set() });
      if (problems.length > 0) throw new AppError('invalid', 'theme_editor.edit_invalid', { details: { problems } });
      const provenance = { source: 'starter', summary: presetHistoryLine(preset) } as const;
      const result = await port.saveDraft(actor, { storeId: actor.storeId, base: input.base, edit, uploads: {}, provenance });
      if (!result.ok) throw new AppError('conflict', 'theme.draft_moved');
      return { versionId: result.versionId, status: result.status, problems: result.problems };
    },

    async changes(actor) {
      requireScope(actor, actor.storeId, 'read_themes');
      const head = await headOf(actor.storeId);
      const read = deps.heads.version?.bind(deps.heads);
      if (read === undefined) throw new AppError('unavailable', 'theme_editor.unavailable');
      const suggested = (await deps.suggestions?.list(actor)) ?? NOTHING_SUGGESTED;
      if (head.kind !== 'working') {
        return { versionId: null, summary: summarizeChanges({ files: head.files, binaries: {} }, { files: head.files, binaries: {} }), suggested };
      }
      const draft = await read(actor.storeId, head.versionId);
      if (draft === undefined) throw new AppError('not_found', 'theme_editor.version_not_found');
      const live = head.publishedId === undefined ? undefined : await read(actor.storeId, head.publishedId);
      return { versionId: head.versionId, summary: summarizeChanges({ files: live?.files, binaries: live?.binaries ?? {} }, draft), suggested };
    },
  };

  /** Approves what the merchant chose, and only what is on the list the merchant was shown: never an id of his own making. */
  async function approving(actor: Actor, chosen: PublishInput['approve']): Promise<ApprovedSuggestions> {
    if (chosen === undefined || deps.suggestions === undefined || chosen.products.length + chosen.pages.length === 0) return NOTHING_APPROVED;
    const listed = await deps.suggestions.list(actor);
    const products = chosen.products.filter((id) => listed.products.some((item) => item.id === id));
    const pages = chosen.pages.filter((handle) => listed.pages.some((item) => item.handle === handle));
    const unlisted = chosen.products.length - products.length + (chosen.pages.length - pages.length);
    const done = products.length + pages.length === 0 ? NOTHING_APPROVED : await deps.suggestions.approve(actor, { products, pages });
    return { ...done, failed: done.failed + unlisted };
  }
}

function refusal(result: Exclude<DraftPublishResult, { ok: true }>): AppError {
  if (result.reason === 'recheck_failed') return new AppError('unprocessable', 'theme.recheck_failed', { details: { problems: result.problems } });
  return new AppError('conflict', result.reason === 'draft_moved' ? 'theme.draft_moved' : 'theme.nothing_to_publish');
}

/** The `assets/<name>` paths an edit refers to as uploads, anywhere in its values. */
function namedAssets(edit: ThemeEdit): readonly string[] {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (typeof value === 'object' && value !== null) {
      const asset: unknown = Reflect.get(value, 'asset');
      if (typeof asset === 'string') found.add(asset);
      Object.values(value).forEach(walk);
    }
  };
  walk(edit);
  return [...found];
}
