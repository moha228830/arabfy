// The working draft (spec 11.4.1): every way of changing a theme (the AI, the shape editor, the code editor, a
// ready theme, a restore) meets on ONE head per store, so two of them can never silently overwrite each other.
//
// The head is the working draft's version, or the published one when nothing waits. An edit starts from the head
// and carries its id as `base`. The comparison with the head is made twice: before the gate (a stale edit costs
// nothing) and again, under the store's row lock, at the moment the head moves, because the gate takes a minute
// and the world moves meanwhile. A version that passed the gate but lost that second comparison stays in the
// history, never the head; one that failed the gate stays `failed`, and the head is where it was.
//
// Publishing publishes the head and empties the working draft in the same transaction. Nothing here publishes
// by itself except what the caller asks for: a restore only ever makes a draft.
import type { GateProblem, GateResult } from '../domain/gate-types.ts';
import type { Provenance } from '../domain/provenance.ts';
import type { Recheck, ThemePublishStore } from './publish-ports.ts';
import type { GateTheme } from './gate/types.ts';
import type { ThemeVersions, VersionHistoryRow } from './save-version.ts';
import { loadStoredTheme } from './stored-theme.ts';

/** The version an edit starts from. */
export interface DraftHead {
  readonly versionId: string;
  /** `working`: the working draft's head. `published`: nothing waits, so the live version is the start. */
  readonly kind: 'working' | 'published';
  /** The live version, if the store has one: it differs from `versionId` while a working draft waits. */
  readonly publishedId: string | undefined;
}

export type SaveOntoResult =
  | {
      readonly ok: true;
      readonly versionId: string;
      readonly status: 'passed' | 'failed';
      readonly problems: readonly GateProblem[];
      /** What the gate said, whole: a caller that records it (the build job) needs more than the problems. */
      readonly result: GateResult;
    }
  /** The head is no longer `base`: someone else saved first. `orphanId` is the version the gate passed anyway (in the history, not the head). */
  | { readonly ok: false; readonly reason: 'draft_moved'; readonly orphanId?: string };

export interface SaveOntoOptions {
  /** The id the new version takes, when the caller needs it before the save. */
  readonly versionId?: string;
}

export interface RestoreOptions {
  /** The head the person was looking at: the restore is refused with `draft_moved` if the head is another one by the time it lands. */
  readonly base?: string;
}

export type RestoreResult = SaveOntoResult | { readonly ok: false; readonly reason: 'not_found' };

export type PublishHeadResult =
  | { readonly ok: true; readonly versionId: string; readonly supersededId: string | undefined }
  | { readonly ok: false; readonly reason: 'draft_moved' | 'nothing_to_publish' | 'not_found' }
  | { readonly ok: false; readonly reason: 'recheck_failed'; readonly problems: readonly GateProblem[] };

export interface HistoryEntry extends VersionHistoryRow {
  /** The working draft's head. */
  readonly working: boolean;
}

export interface WorkingDraft {
  /** The head: the working draft, else the published version, else undefined (the store has no theme). */
  head(storeId: string): Promise<DraftHead | undefined>;
  /** Saves `theme` as a new version on top of `base` (the head the edit started from; undefined when the store had none). */
  saveOnto(storeId: string, base: string | undefined, theme: GateTheme, provenance: Provenance, options?: SaveOntoOptions): Promise<SaveOntoResult>;
  /** Publishes the working draft's head, which must be `versionId`, and empties the working draft. */
  publish(storeId: string, versionId: string): Promise<PublishHeadResult>;
  /** Empties the working draft. The versions stay in the history; the published one is untouched. */
  discard(storeId: string): Promise<void>;
  /** A new version copied from an old one (files and pictures) on top of the head, as the working draft. Never publishes. */
  restore(storeId: string, oldVersionId: string, actor: Omit<Provenance, 'source'>, options?: RestoreOptions): Promise<RestoreResult>;
  history(storeId: string, limit?: number): Promise<readonly HistoryEntry[]>;
}

export interface WorkingDraftDeps {
  readonly versions: Pick<ThemeVersions, 'save' | 'files' | 'binaries' | 'history'>;
  readonly store: ThemePublishStore;
  /** b2, b3 and b6 on today's contract and data, before a publish. */
  readonly recheck: Recheck;
}

const HISTORY_LIMIT = 50;

function problemsOf(result: { readonly checks: readonly { readonly outcome: string; readonly problems: readonly GateProblem[] }[] }): readonly GateProblem[] {
  return result.checks.filter((check) => check.outcome === 'fail').flatMap((check) => check.problems);
}

export function createWorkingDraft(deps: WorkingDraftDeps): WorkingDraft {
  const { store, versions } = deps;

  const head = (storeId: string): Promise<DraftHead | undefined> =>
    store.inTransaction(storeId, async (tx) => {
      const [working, published] = [await tx.workingId(), await tx.published()];
      if (working !== undefined) return { versionId: working, kind: 'working', publishedId: published?.id };
      return published === undefined ? undefined : { versionId: published.id, kind: 'published', publishedId: published.id };
    });

  async function saveOnto(storeId: string, base: string | undefined, theme: GateTheme, provenance: Provenance, options: SaveOntoOptions = {}): Promise<SaveOntoResult> {
    // The cheap refusal first: an edit that started from an old head is refused before the gate spends a minute on it.
    if ((await head(storeId))?.versionId !== base) return { ok: false, reason: 'draft_moved' };

    const saved = await versions.save({ storeId, ...(base === undefined ? {} : { parentId: base }), theme, provenance, ...(options.versionId === undefined ? {} : { versionId: options.versionId }) });
    if (saved.status === 'failed') return { ok: true, versionId: saved.versionId, status: 'failed', problems: problemsOf(saved.result), result: saved.result };

    // The head may have moved while the gate ran. Decided under the lock, so two saves from one base cannot both win.
    const moved = await store.inTransaction(storeId, async (tx) => {
      await tx.lockThemeState();
      const current = (await tx.workingId()) ?? (await tx.published())?.id;
      if (current !== base) return true;
      await tx.setWorkingId(saved.versionId);
      return false;
    });
    return moved ? { ok: false, reason: 'draft_moved', orphanId: saved.versionId } : { ok: true, versionId: saved.versionId, status: 'passed', problems: [], result: saved.result };
  }

  async function publish(storeId: string, versionId: string): Promise<PublishHeadResult> {
    const first = await store.inTransaction(storeId, async (tx) => ({ working: await tx.workingId(), version: await tx.version(versionId) }));
    if (first.version === undefined) return { ok: false, reason: 'not_found' };
    if (first.working === undefined) return { ok: false, reason: 'nothing_to_publish' };
    if (first.working !== versionId) return { ok: false, reason: 'draft_moved' };

    // The re-check renders pages and can take seconds: never while the lock is held.
    const verdict = await deps.recheck({ storeId, versionId, contractVersion: first.version.contractVersion });
    if (!verdict.passed) return { ok: false, reason: 'recheck_failed', problems: verdict.problems };

    return store.inTransaction(storeId, async (tx): Promise<PublishHeadResult> => {
      await tx.lockThemeState();
      const working = await tx.workingId();
      if (working === undefined) return { ok: false, reason: 'nothing_to_publish' };
      if (working !== versionId) return { ok: false, reason: 'draft_moved' };
      const live = await tx.published();
      // The pointer goes first, the same transaction: nobody sees a published version that is also still a draft.
      await tx.setWorkingId(undefined);
      if (live !== undefined && !(await tx.transition(live.id, 'published', 'superseded'))) throw new Error('the published version changed under the lock');
      if (!(await tx.transition(versionId, 'passed', 'published'))) throw new Error('the working draft was not passed under the lock');
      return { ok: true, versionId, supersededId: live?.id };
    });
  }

  return {
    head,
    saveOnto,
    publish,
    async discard(storeId) {
      await store.inTransaction(storeId, async (tx) => {
        await tx.lockThemeState();
        await tx.setWorkingId(undefined);
      });
    },
    async restore(storeId, oldVersionId, actor, options = {}) {
      const old = await store.inTransaction(storeId, (tx) => tx.version(oldVersionId));
      // A draft was never finished and a failed version never passed: neither is something to go back to.
      if (old === undefined || !(old.status === 'passed' || old.status === 'published' || old.status === 'superseded')) return { ok: false, reason: 'not_found' };
      const theme = await loadStoredTheme(versions, storeId, oldVersionId);
      if (theme === undefined) return { ok: false, reason: 'not_found' };
      const current = await head(storeId);
      // A caller that names its base is held to it: saveOnto refuses when the head is another one, before the gate and again under the lock.
      return saveOnto(storeId, options.base ?? current?.versionId, theme, { ...actor, source: 'restore' });
    },
    async history(storeId, limit = HISTORY_LIMIT) {
      const [rows, working] = await Promise.all([versions.history(storeId, limit), store.inTransaction(storeId, (tx) => tx.workingId())]);
      return rows.map((row) => ({ ...row, working: row.id === working }));
    },
  };
}
