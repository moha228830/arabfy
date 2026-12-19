// The model relay's view of a job, the usage ledger, and the cost caps (spec
// §12.6). Costs are integers in micro-dollars (1 USD = 1_000_000), never
// floats: the same rule as money (§6).

export const MICRO_USD_PER_USD = 1_000_000n;

/** What a valid job token stands for. Accounts arrive in m3; until then a job names its account id as data. */
export interface JobTokenClaims {
  readonly jobId: string;
  readonly storeId: string;
  readonly accountId: string;
  /** Scopes of whoever asked for the job (§12.5): theme, catalog, content. */
  readonly scopes: readonly JobScope[];
}

export const JOB_SCOPES = ['theme', 'catalog', 'content'] as const;
export type JobScope = (typeof JOB_SCOPES)[number];

/** Resolves a job token to its claims; undefined when unknown, expired, revoked, or the job is terminal or waiting for an answer. */
export interface JobTokenVerifier {
  verify(token: string): Promise<JobTokenClaims | undefined>;
}

export type UsageKind = 'model' | 'image';

/**
 * pending: written before the provider call, cost unknown yet.
 * settled: the provider reported the cost.
 * estimated: not settled within 15 minutes; settled from the estimate and logged.
 */
export type UsageStatus = 'pending' | 'settled' | 'estimated';

export const USAGE_SETTLE_WITHIN_MS = 15 * 60 * 1000;

/** The caps (§12.6), checked before every model request and every image. */
export interface CostCaps {
  /** Per job. Default 2 USD. Reaching it fails the job with budget_exhausted. */
  readonly jobMicroUsd: bigint;
  /** Per account per calendar month (UTC), from the plan. New jobs are refused when reached. */
  readonly accountMonthlyMicroUsd: bigint;
  /** Platform-wide per UTC day, set by the platform admin. All new requests stop when reached. */
  readonly platformDailyMicroUsd: bigint;
}

export const DEFAULT_JOB_CAP_MICRO_USD = 2n * MICRO_USD_PER_USD;

/** Which cap stopped a request; the relay answers with it so the job can fail honestly. */
export type CapHit = 'job' | 'account' | 'platform';

/** Typed provider errors (§12.6); each kind has its own message for the merchant. */
export type ProviderErrorKind = 'rate_limited' | 'unavailable' | 'bad_request' | 'auth' | 'timeout' | 'unknown';

export interface ProviderError {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status: number | undefined;
}
