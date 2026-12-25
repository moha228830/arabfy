// What the admin use cases need from the outside, declared here and implemented in infra,
// so they know nothing of Postgres. Every instant comes from the injected clock.
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import type { StoreLocale, StoreStatus } from '../../stores/index.ts';
import type { MetricsRead } from './metrics-types.ts';

export interface MfaRecord {
  readonly accountId: string;
  readonly secret: string;
  readonly confirmedAt: Date | undefined;
  /** The newest 30-second step a code was accepted for. */
  readonly lastStep: number;
}

export interface NewSession {
  readonly id: string;
  readonly accountId: string;
  readonly tokenHash: string;
  readonly now: Date;
  readonly expiresAt: Date;
}

/** The platform-scoped statements (the admin's own tables, one transaction). */
export interface AdminTx {
  mfa(accountId: string): Promise<MfaRecord | undefined>;
  /** Keeps a secret for an account that has not confirmed one yet (a second try replaces it); false when one is confirmed already. */
  saveSecret(accountId: string, secret: string, now: Date): Promise<boolean>;
  confirmMfa(accountId: string, now: Date): Promise<void>;
  /** Moves the accepted step forward; false when `step` is not newer than the last one (the code was used, or is older). */
  takeStep(accountId: string, step: number): Promise<boolean>;
  replaceRecoveryCodes(accountId: string, codes: readonly { readonly id: string; readonly hash: string }[], now: Date): Promise<void>;
  unspentRecoveryCodes(accountId: string): Promise<readonly { readonly id: string; readonly hash: string }[]>;
  spendRecoveryCode(id: string, now: Date): Promise<boolean>;
  insertSession(session: NewSession): Promise<void>;
  /** Marks the session used and moves its idle expiry; undefined when it is unknown, revoked or expired. */
  touchSession(tokenHash: string, now: Date, expiresAt: Date): Promise<{ readonly id: string; readonly accountId: string } | undefined>;
  revokeSession(tokenHash: string, now: Date): Promise<void>;
  revokeSessionsOf(accountId: string, now: Date): Promise<void>;
  setRequestStatus(id: string, status: RequestStatus, now: Date): Promise<boolean>;
  setPlatformDailyLimit(limitMicroUsd: bigint, id: string, now: Date): Promise<void>;
}

export interface AdminStore {
  transaction<T>(work: (tx: AdminTx) => Promise<T>): Promise<T>;
}

export interface EntryRecord {
  readonly storeId: string;
  readonly id: string;
  readonly adminAccountId: string;
  readonly reason: string;
  readonly startedAt: Date;
  readonly expiresAt: Date;
  readonly endedAt: Date | undefined;
}

export interface NewEntry {
  readonly id: string;
  readonly adminAccountId: string;
  readonly reason: string;
  readonly tokenHash: string;
  readonly startedAt: Date;
  readonly expiresAt: Date;
}

export interface EntryAudit {
  readonly id: string;
  readonly adminAccountId: string;
  readonly action: string;
  readonly entryId: string;
  readonly details: Readonly<Record<string, string>>;
  readonly at: Date;
}

/** The statements inside ONE store's transaction (row level security applies). */
export interface EntryTx {
  insertEntry(entry: NewEntry): Promise<void>;
  /** The admin's entry that has not ended or run out at `now`. */
  liveEntry(adminAccountId: string, now: Date): Promise<EntryRecord | undefined>;
  endEntry(id: string, now: Date): Promise<boolean>;
  entries(): Promise<readonly EntryRecord[]>;
  audit(line: EntryAudit): Promise<void>;
}

export interface EntryStore {
  inStore<T>(storeId: string, work: (tx: EntryTx) => Promise<T>): Promise<T>;
  /** Across stores, as the platform role: the live entry a bearer token names. */
  byTokenHash(tokenHash: string, now: Date): Promise<EntryRecord | undefined>;
  /** Across stores: every live entry of one admin. */
  liveEntriesOf(adminAccountId: string, now: Date): Promise<readonly EntryRecord[]>;
}

export type RequestStatus = 'pending' | 'replied' | 'closed';

export interface Page<T> {
  readonly items: readonly T[];
  readonly total: number;
}

/** A query as a caller may give it: every field optional, and "missing" may be spelled undefined. */
export type Loose<T> = { readonly [K in keyof T]?: T[K] | undefined };

export interface PageQuery {
  readonly limit: number;
  readonly offset: number;
}

export interface StoreQuery extends PageQuery {
  readonly q?: string | undefined;
  readonly status?: StoreStatus | undefined;
}

export interface StoreRow {
  readonly id: string;
  readonly name: string;
  readonly subdomain: string;
  readonly status: StoreStatus;
  readonly ownerEmail: string | undefined;
  readonly createdAt: Date;
  readonly statusChangedAt: Date;
}

export interface StoreDetail extends StoreRow {
  readonly approvedAt: Date | undefined;
  readonly suspendedAt: Date | undefined;
  readonly closedAt: Date | undefined;
  /** When the owner paused it, while it is paused (the store stays active). */
  readonly pausedAt: Date | undefined;
  readonly ownerEmailConfirmed: boolean;
  readonly currency: CurrencyCode;
  readonly locale: StoreLocale;
  readonly members: number;
  readonly jobs: number;
  /** The reason of the last suspension, when the store is suspended. */
  readonly suspensionReason: string | undefined;
}

export interface RequestRow {
  readonly id: string;
  readonly kind: string;
  readonly status: RequestStatus;
  readonly name: string | undefined;
  readonly phone: string;
  readonly need: string;
  readonly createdAt: Date;
  /** The email of the account that sent it from the panel (an upgrade request names none by phone), for the admin who answers. */
  readonly accountEmail: string | undefined;
}

export interface JobRow {
  readonly storeId: string;
  readonly storeName: string;
  readonly id: string;
  readonly kind: string;
  readonly state: string;
  readonly failureReason: string | undefined;
  readonly modelRequests: number;
  readonly createdAt: Date;
  /** Micro-dollars the job's ledger rows settled at (pending rows counted at their estimate). */
  readonly costMicroUsd: string;
}

export interface JobQuery extends PageQuery {
  readonly state?: string | undefined;
  readonly storeId?: string | undefined;
}

export interface UsageSummary {
  /** The platform's spend today (UTC), in micro-dollars. */
  readonly todayMicroUsd: string;
  /** The daily circuit breaker an admin set, or undefined when the configured default stands. */
  readonly dailyLimitMicroUsd: string | undefined;
  readonly byStatus: Readonly<Record<string, number>>;
  /** The accounts that spent most this month. */
  readonly topAccounts: readonly { readonly accountId: string; readonly microUsd: string }[];
}

export interface AuditQuery extends PageQuery {
  readonly storeId?: string | undefined;
  /** A part of a store's name or subdomain. */
  readonly store?: string | undefined;
  readonly action?: string | undefined;
  readonly actorKind?: string | undefined;
}

export interface AuditRow {
  readonly source: 'store' | 'platform';
  readonly id: string;
  readonly storeId: string | undefined;
  readonly storeName: string | undefined;
  readonly actorKind: string | undefined;
  readonly actorId: string | undefined;
  /** The email of the actor when the actor is platform staff; never a merchant's or a shopper's. */
  readonly actorEmail: string | undefined;
  readonly action: string;
  readonly outcome: string | undefined;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}

export interface Health {
  readonly database: 'ok';
  readonly outbox: { readonly pending: number; readonly dead: number; readonly oldestPendingSeconds: number };
  readonly jobs: { readonly queued: number; readonly running: number; readonly failedLastDay: number };
  readonly requests: { readonly pending: number };
  /** The build success rate of the newest 200 real jobs, as the background check last measured it (spec 18, BLD-13). */
  readonly buildSuccess: { readonly ratePermille: number | undefined; readonly sample: number; readonly firing: boolean };
  readonly checkedAt: Date;
}

/** The admin's read side: across stores, as the platform role, which can read and never write. */
export interface AdminReader {
  searchStores(query: StoreQuery): Promise<Page<StoreRow>>;
  storeDetail(storeId: string): Promise<StoreDetail | undefined>;
  serviceRequests(query: PageQuery & { readonly status?: RequestStatus | undefined }): Promise<Page<RequestRow>>;
  jobs(query: JobQuery): Promise<Page<JobRow>>;
  usage(now: Date): Promise<UsageSummary>;
  audit(query: AuditQuery): Promise<Page<AuditRow>>;
  health(now: Date): Promise<Health>;
  /** The account that owns the store, when it has one. */
  ownerAccountOf(storeId: string): Promise<string | undefined>;
  /** The platform's counts, as of `now` (the metrics screen). */
  metrics(now: Date): Promise<MetricsRead>;
}

/** The erasure after a store is deleted (SEC-12). */
export interface PurgeRepository {
  /** Deleted stores whose personal data has not been erased yet, oldest first. */
  unpurged(): Promise<readonly string[]>;
  purge(storeId: string, at: Date): Promise<void>;
}

/** The files of a store on whatever holds them. Idempotent: a store with no files is erased already. */
export interface FileEraser {
  eraseStoreFiles(storeId: string): Promise<void>;
}
