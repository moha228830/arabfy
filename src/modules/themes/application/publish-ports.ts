// What publishing needs from the outside (spec 11.4): the store's theme state
// inside one database transaction. Declared here, implemented in infra, so the
// use case in publish.ts has no idea Postgres exists.
import type { GateProblem } from '../domain/gate-types.ts';

export const VERSION_STATUSES = ['draft', 'passed', 'failed', 'published', 'superseded'] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export interface ThemeVersionRecord {
  readonly id: string;
  readonly status: VersionStatus;
  readonly contractVersion: number;
}

/** One open transaction on one store. Nothing here is visible to other connections until it ends. */
export interface PublishTransaction {
  /**
   * Takes the row lock on the store's theme state (creating the row the first
   * time) and holds it until the transaction ends: concurrent publishes in one
   * store run one after another.
   */
  lockThemeState(): Promise<void>;
  version(id: string): Promise<ThemeVersionRecord | undefined>;
  /** The store's published version, if any. */
  published(): Promise<ThemeVersionRecord | undefined>;
  /** The head of the working draft: a `passed` version the store's pointer names, or undefined (spec 11.4.1). */
  workingId(): Promise<string | undefined>;
  /** Moves the working draft's pointer; undefined empties it. Only meaningful under the lock. */
  setWorkingId(id: string | undefined): Promise<void>;
  /** Compare then swap (spec 6): true when the version was in `from` and is now in `to`. */
  transition(id: string, from: VersionStatus, to: VersionStatus): Promise<boolean>;
}

export interface ThemePublishStore {
  /** Runs `fn` in one transaction for the store: it commits when `fn` returns and rolls back when it throws. */
  inTransaction<T>(storeId: string, fn: (tx: PublishTransaction) => Promise<T>): Promise<T>;
}

/** What the b2, b3 and b6 re-check is asked about (spec 11.4: on the current contract and the store's current data). */
export interface RecheckTarget {
  readonly storeId: string;
  readonly versionId: string;
  readonly contractVersion: number;
}

export type RecheckResult = { readonly passed: true } | { readonly passed: false; readonly problems: readonly GateProblem[] };

/** Re-runs b2, b3 and b6 for a version. Supplied by whoever wires the gate; the use case only calls it. */
export type Recheck = (target: RecheckTarget) => Promise<RecheckResult>;
