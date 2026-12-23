// The shape editor's door to the working draft (spec 13.4, 11.4.1): `ThemeEditorHeads` and `ThemeEditorDraftPort`
// as declared by the editor module, implemented over the working draft service so the editor, the AI, the code
// editor and the ready themes all meet on the same head and the same base rule.
import type { Actor } from '../../../kernel/actor.ts';
import { newId } from '../../../kernel/ids.ts';
import { describeBinaries } from '../domain/binary-sniff.ts';
import { applyEdit } from '../domain/editor/edit.ts';
import type { ThemeBinaries } from '../domain/theme-binaries.ts';
import type { ThemeVersions } from './save-version.ts';
import { loadStoredTheme } from './stored-theme.ts';
import type { DraftSaveInput, DraftSaveResult, ThemeEditorDraftPort, ThemeEditorHeads } from './theme-editor/ports.ts';
import type { WorkingDraft } from './working-draft.ts';

export interface EditorDraftDeps {
  readonly drafts: Pick<WorkingDraft, 'head' | 'saveOnto' | 'publish' | 'discard' | 'history' | 'restore'>;
  readonly versions: Pick<ThemeVersions, 'files' | 'binaries'>;
  readonly newId?: () => string;
}

export function createEditorDraft(deps: EditorDraftDeps): ThemeEditorHeads & ThemeEditorDraftPort {
  const makeId = deps.newId ?? newId;
  return {
    async head(storeId) {
      const head = await deps.drafts.head(storeId);
      if (head === undefined) return undefined;
      const files = await deps.versions.files(storeId, head.versionId);
      if (files === undefined) return undefined;
      return { versionId: head.versionId, kind: head.kind, files, publishedId: head.publishedId };
    },

    async version(storeId, versionId) {
      const [files, binaries] = await Promise.all([deps.versions.files(storeId, versionId), deps.versions.binaries(storeId, versionId)]);
      return files === undefined ? undefined : { files, binaries: binaries ?? {} };
    },

    async saveDraft(actor: Actor, input: DraftSaveInput): Promise<DraftSaveResult> {
      const stored = await loadStoredTheme(deps.versions, input.storeId, input.base);
      // The version the edit started from is gone (retention): there is nothing to apply it to, and it was not the head any more.
      if (stored === undefined) return { ok: false, reason: 'draft_moved' };
      // The new version's pictures are addressed under its own id, so the id is chosen before the save.
      const versionId = makeId();
      const binaryContents: ThemeBinaries = { ...stored.binaryContents, ...input.uploads };
      const theme = {
        ...stored,
        files: applyEdit(stored.files, input.edit, { assetVersionId: versionId, rebaseFrom: input.base }),
        binaries: describeBinaries(binaryContents),
        binaryContents,
      };
      const saved = await deps.drafts.saveOnto(input.storeId, input.base, theme, { source: input.provenance?.source ?? 'editor', actorKind: actor.kind, actorId: actor.id, ...(input.provenance === undefined ? {} : { summary: input.provenance.summary }) }, { versionId });
      return saved.ok ? { ok: true, versionId: saved.versionId, status: saved.status, problems: saved.problems } : { ok: false, reason: 'draft_moved' };
    },

    async publish(actor, input) {
      const published = await deps.drafts.publish(actor.storeId, input.versionId);
      if (published.ok) return { ok: true, versionId: published.versionId };
      if (published.reason === 'recheck_failed') return { ok: false, reason: 'recheck_failed', problems: published.problems };
      return { ok: false, reason: published.reason === 'draft_moved' ? 'draft_moved' : 'nothing_to_publish' };
    },

    discard: (actor) => deps.drafts.discard(actor.storeId),
    history: (actor) => deps.drafts.history(actor.storeId),
    async restore(actor, input) {
      const restored = await deps.drafts.restore(actor.storeId, input.versionId, { actorKind: actor.kind, actorId: actor.id }, { base: input.base });
      if (restored.ok) return { ok: true, versionId: restored.versionId, status: restored.status, problems: restored.problems };
      return { ok: false, reason: restored.reason === 'not_found' ? 'not_found' : 'draft_moved' };
    },
  };
}
