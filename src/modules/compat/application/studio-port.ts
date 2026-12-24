// What the editor's routes need from the studio and the theme publisher (spec 13.3), as the
// compat module wants to read it: one object the composition root builds from the studio's
// jobs, runner, usage ledger, attachments shelf and tier choices, and the themes' publisher and preview
// tokens. Types of the studio's public face only (spec 5.2); the themes' side is told in the
// terms the editor needs, so this module imports nothing of the themes' insides.
import type { AttachmentShelf, Balance, CancelResult, Jobs, UsageStatementSource } from '../../studio/index.ts';

/** A model tier as the picker draws it (`/api/model-tiers`). */
export interface ModelTier {
  readonly id: string;
  readonly alias: { readonly ar: string; readonly en: string };
  readonly description: { readonly ar: string; readonly en: string };
  readonly costBand: number;
  readonly vision: boolean;
}

/** The merchant's address of a draft: a token bound to one store and one theme version. */
export interface CompatPreviewLinks {
  issue(storeId: string, versionId: string): Promise<{ readonly token: string }>;
  /** Keeps a token alive for another stretch; false when it is gone (then the caller issues a new one). */
  renew(storeId: string, token: string): Promise<boolean>;
}

export type PublishOutcome = { readonly ok: true } | { readonly ok: false; readonly reason: 'not_found' | 'not_publishable' | 'recheck_failed' | 'conflict' };

/** The version every edit starts from and the page shows (spec 11.4.1): the working draft, or the live version when none waits. */
export interface CompatHead {
  readonly id: string;
  readonly kind: 'working' | 'published';
}

/** One theme version of a store as the editor lists it: only the ones that passed the gate are offered. */
export interface VersionRow {
  readonly id: string;
  readonly status: 'passed' | 'published' | 'superseded';
  readonly at: Date;
  /** What the merchant asked when this version was made (the job's words), when a job made it. */
  readonly label: string | undefined;
  /** How many files the job wrote for it, when a job made it. */
  readonly changedFiles: number | undefined;
}

export type RevertOutcome = { readonly ok: true; readonly versionId: string } | { readonly ok: false; readonly reason: 'not_found' | 'gate_failed' | 'draft_moved' };

export interface CompatVersions {
  /** The store's versions that passed the gate, newest first. The first is the draft the preview shows (spec 12.2 rule 8). */
  list(storeId: string): Promise<readonly VersionRow[]>;
  /** The head of the store's working draft, or its live version when no draft waits; undefined before any version exists. */
  head(storeId: string): Promise<CompatHead | undefined>;
  /** Publishes the working draft's head (which must be `versionId`) and empties the draft. */
  publish(storeId: string, versionId: string): Promise<PublishOutcome>;
  /** Copies an earlier version (files and pictures) into a new version that becomes the working draft; nothing is erased and nothing is published. */
  revertTo(storeId: string, versionId: string, by?: { readonly kind: 'owner' | 'staff' | 'platform_admin'; readonly id: string }): Promise<RevertOutcome>;
}

/** The tier each store picked (`PUT /api/projects/:id/tier`), kept per store so it outlives a restart. */
export interface TierChoices {
  get(storeId: string): Promise<string | undefined>;
  set(storeId: string, tierId: string): Promise<void>;
  /** Several stores' choices at once, for the project list; a store that never chose is absent. */
  many(storeIds: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

export interface CompatStudio {
  readonly jobs: Pick<Jobs, 'createJob' | 'answer' | 'events' | 'recentJobs'>;
  /** The stop button: cancels the job, revokes its tokens and ends its requests and engine (spec 12.2 rule 5). */
  readonly stop: (address: { readonly storeId: string; readonly jobId: string }) => Promise<CancelResult>;
  readonly attachments: AttachmentShelf;
  readonly balance: (accountId: string, now: Date) => Promise<Balance>;
  readonly statement: UsageStatementSource;
  /** What a job has cost so far, in micro-dollars. */
  readonly spentOnJob: (storeId: string, jobId: string) => Promise<bigint>;
  readonly versions: CompatVersions;
  readonly previews: CompatPreviewLinks;
  readonly tiers: readonly ModelTier[];
  readonly defaultTierId: string;
  readonly tierChoices: TierChoices;
  /** What starting a build is expected to cost, in the page's units (1000 = one dollar): it is told «يكفي لبناء …». */
  readonly buildFloorUnits: number;
  /** A preview address stays the same while the merchant is working; after this much idle time it is renewed (spec 13.3). */
  readonly previewIdleMs: number;
  /**
   * What the store's running build shows on the preview address (spec 11.8), when it shows anything: the token of an address that
   * shows it whatever versions the store has (a first build has none), and a number that moves with every new snapshot.
   */
  readonly live?: (storeId: string) => Promise<{ readonly token: string; readonly seq: number } | undefined>;
}
