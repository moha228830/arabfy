// Saving a theme version (spec 11.4, 11.5). Every save is a new version that
// never changes: a draft with its files, then the gate's verdict. The verdict
// is what 0004 allows and nothing else: `passed` only for a result that says
// passed AND has all eleven checks without a failure, `failed` for the rest.
// The gate is a function passed in; it runs outside any database transaction,
// because it can take a minute.
import { newId } from '../../../kernel/ids.ts';
import { CONTRACT_VERSION } from '../domain/contract.ts';
import { gatePassed, type GateResult } from '../domain/gate-types.ts';
import { UNKNOWN_PROVENANCE, clipSummary, type Provenance } from '../domain/provenance.ts';
import type { ThemeSource } from '../domain/render-types.ts';
import { NO_BINARIES, type ThemeBinaries } from '../domain/theme-binaries.ts';
import type { GateInput, GateTheme } from './gate/types.ts';

/** A version as it is first written: a draft with its text files and its binaries. */
export interface NewDraft {
  readonly storeId: string;
  readonly id: string;
  readonly parentId: string | undefined;
  readonly contractVersion: number;
  readonly files: ThemeSource;
  readonly binaries: ThemeBinaries;
  readonly provenance: Provenance;
}

/** One row of a store's history (spec 11.4.1): every version, whatever became of it. */
export interface VersionHistoryRow {
  readonly id: string;
  readonly status: 'draft' | 'passed' | 'failed' | 'published' | 'superseded';
  readonly provenance: Provenance;
  readonly createdAt: Date;
}

/** The theme versions of a store, in the database. The status rules themselves are the database's. */
export interface ThemeVersionStore {
  /** The draft and all its files and binaries in one transaction: all of it, or none. */
  createDraft(draft: NewDraft): Promise<void>;
  /** draft -> passed | failed with the result; false when the version was not a draft. */
  seal(storeId: string, versionId: string, status: 'passed' | 'failed', result: GateResult): Promise<boolean>;
  /** The text files of a version, or undefined when the store has no such version. */
  files(storeId: string, versionId: string): Promise<ThemeSource | undefined>;
  /** The binary files of a version (images, fonts), or undefined when the store has no such version. */
  binaries(storeId: string, versionId: string): Promise<ThemeBinaries | undefined>;
  /** The store's published version, if any. */
  publishedId(storeId: string): Promise<string | undefined>;
  /** Every version of the store, newest first. */
  history(storeId: string, limit: number): Promise<readonly VersionHistoryRow[]>;
}

export interface SaveVersionInput {
  readonly storeId: string;
  /** The version this one was built from. */
  readonly parentId?: string;
  readonly theme: GateTheme;
  /** How this version came to be; an older caller that names nothing is recorded as an edit by the platform. */
  readonly provenance?: Provenance;
  /** The id the new version takes, when the caller needs it before the save (the editor's pictures are addressed under it). */
  readonly versionId?: string;
}

export interface SavedVersion {
  readonly versionId: string;
  readonly status: 'passed' | 'failed';
  /** What was stored: for a failure, with `passed` false whatever the gate wrote. */
  readonly result: GateResult;
}

export interface ThemeVersions {
  /** Writes a draft, runs the full gate on it, and records its verdict. A gate that throws leaves the draft a draft. */
  save(input: SaveVersionInput): Promise<SavedVersion>;
  files(storeId: string, versionId: string): Promise<ThemeSource | undefined>;
  /** The binary files of a version, or undefined when the store has no such version. */
  binaries(storeId: string, versionId: string): Promise<ThemeBinaries | undefined>;
  publishedId(storeId: string): Promise<string | undefined>;
  history(storeId: string, limit: number): Promise<readonly VersionHistoryRow[]>;
}

export interface ThemeVersionsDeps {
  readonly store: ThemeVersionStore;
  /** The full gate (b1 to b11), on the theme and the store's own data. */
  readonly gate: (input: GateInput) => Promise<GateResult>;
  readonly newId?: () => string;
}

export function createThemeVersions(deps: ThemeVersionsDeps): ThemeVersions {
  const { store } = deps;
  const makeId = deps.newId ?? newId;
  return {
    async save(input) {
      const id = input.versionId ?? makeId();
      await store.createDraft({
        storeId: input.storeId,
        id,
        parentId: input.parentId,
        contractVersion: CONTRACT_VERSION,
        files: input.theme.files,
        binaries: input.theme.binaryContents ?? NO_BINARIES,
        provenance: { ...(input.provenance ?? UNKNOWN_PROVENANCE), summary: clipSummary(input.provenance?.summary) },
      });
      const publishedId = await store.publishedId(input.storeId);
      const publishedFiles = publishedId === undefined ? undefined : await store.files(input.storeId, publishedId);
      const publishedBinaries = publishedId === undefined ? undefined : await store.binaries(input.storeId, publishedId);
      const gateResult = await deps.gate({ ...input.theme, storeId: input.storeId, publishedFiles, publishedBinaries });

      // The database mirrors gatePassed(); this decides the status from the same rule, so it is never a constraint error.
      const status = gateResult.passed && gatePassed(gateResult.checks) ? 'passed' : 'failed';
      const result: GateResult = status === 'failed' && gateResult.passed ? { ...gateResult, passed: false } : gateResult;
      if (!(await store.seal(input.storeId, id, status, result))) throw new Error(`theme version ${id} was not a draft when its verdict came`);
      return { versionId: id, status, result };
    },
    files: (storeId, versionId) => store.files(storeId, versionId),
    binaries: (storeId, versionId) => store.binaries(storeId, versionId),
    publishedId: (storeId) => store.publishedId(storeId),
    history: (storeId, limit) => store.history(storeId, limit),
  };
}
