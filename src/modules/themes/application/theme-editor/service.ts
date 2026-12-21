// The theme editor's use cases (spec 13.4, 11.4.1): read what the merchant can edit, take an uploaded
// picture, open a preview address, and hand an edit to the working draft. Every call is judged by the actor's
// scopes first (read_themes to look, write_themes to change), and a change is refused while a build job runs
// on the store (THM-19). An edit is checked against the base version's own schemas before anyone saves it, so
// what reaches the draft port is only values the theme says it accepts.
import { AppError } from '../../../../kernel/errors.ts';
import { requireScope, type Actor } from '../../../../kernel/actor.ts';
import { LIMITS } from '../../domain/contract.ts';
import { checkEdit, type ThemeEdit } from '../../domain/editor/edit.ts';
import { checkThemeImage } from '../../domain/editor/image.ts';
import { buildEditorView, type EditorView } from '../../domain/editor/view.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { DraftPublishResult, EditorBuildActivity, EditorHead, EditorPreviewAddress, ThemeEditorDraftPort, ThemeEditorHeads, ThemeEditorPreviews } from './ports.ts';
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

export interface ThemeEditor {
  state(actor: Actor): Promise<EditorState>;
  stageUpload(actor: Actor, file: { readonly bytes: Uint8Array; readonly filename: string }): Promise<StagedUpload>;
  preview(actor: Actor, versionId: string): Promise<EditorPreviewAddress>;
  saveDraft(actor: Actor, input: { readonly base: string; readonly edit: ThemeEdit }): Promise<SavedDraft>;
  publish(actor: Actor, versionId: string): Promise<{ readonly versionId: string }>;
  discard(actor: Actor): Promise<void>;
}

export interface ThemeEditorDeps {
  readonly heads: ThemeEditorHeads;
  readonly previews: ThemeEditorPreviews;
  readonly jobs: EditorBuildActivity;
  readonly stage: UploadStage;
  /** The working draft's save, publish and discard. Absent until that step is plugged in. */
  readonly draft?: ThemeEditorDraftPort;
}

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

    async publish(actor, versionId) {
      const port = await changing(actor);
      const result = await port.publish(actor, { versionId });
      if (!result.ok) throw refusal(result);
      return { versionId: result.versionId };
    },

    async discard(actor) {
      const port = await changing(actor);
      await port.discard(actor);
    },
  };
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
