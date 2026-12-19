// Typed relay errors (spec §12.6). The body is what the engine reads: a stable
// `type` and `code`, a fixed English message, never anything the provider said
// (its body can echo secrets) and never the provider key.
import type { CapHit, ProviderErrorKind } from '../../domain/usage.ts';

export type RelayErrorType =
  | ProviderErrorKind
  | 'invalid_request' // a field the relay does not allow, or a body it cannot read
  | 'context_too_large'
  | 'cost_cap' // one of the three caps; `cap` says which
  | 'request_limit' // the job's 150 model requests
  | 'job_stopped'; // the job was stopped while the request was in flight

export interface RelayErrorBody {
  readonly error: {
    readonly type: RelayErrorType;
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly cap?: CapHit;
    readonly field?: string;
  };
}

export interface RelayFailure {
  readonly status: number;
  readonly body: RelayErrorBody;
  /** Seconds, for a retryable error the engine may honour. */
  readonly retryAfterSeconds?: number;
}

const MESSAGES: Readonly<Record<RelayErrorType, string>> = {
  rate_limited: 'The model provider is busy. Try again shortly.',
  unavailable: 'The model provider is temporarily unavailable.',
  bad_request: 'The model provider refused the request.',
  auth: 'The relay could not authenticate with the model provider.',
  timeout: 'The model provider did not answer in time.',
  unknown: 'The model provider failed in an unexpected way.',
  invalid_request: 'The request is not allowed.',
  context_too_large: 'The prompt is larger than the context limit.',
  cost_cap: 'A cost cap was reached.',
  request_limit: 'The job reached its limit of model requests.',
  job_stopped: 'The job was stopped.',
};

const STATUS: Readonly<Record<RelayErrorType, number>> = {
  rate_limited: 429,
  unavailable: 503,
  bad_request: 400,
  auth: 502,
  timeout: 504,
  unknown: 502,
  invalid_request: 400,
  context_too_large: 413,
  cost_cap: 402,
  request_limit: 402,
  job_stopped: 409,
};

const RETRYABLE: ReadonlySet<RelayErrorType> = new Set(['rate_limited', 'unavailable', 'timeout']);

export interface FailureOptions {
  readonly code?: string;
  readonly cap?: CapHit;
  readonly field?: string;
  readonly message?: string;
}

export function failure(type: RelayErrorType, options: FailureOptions = {}): RelayFailure {
  return {
    status: STATUS[type],
    body: {
      error: {
        type,
        code: options.code ?? type,
        message: options.message ?? MESSAGES[type],
        retryable: RETRYABLE.has(type),
        ...(options.cap === undefined ? {} : { cap: options.cap }),
        ...(options.field === undefined ? {} : { field: options.field }),
      },
    },
  };
}

export function unauthenticated(): RelayFailure {
  return {
    status: 401,
    body: { error: { type: 'auth', code: 'invalid_token', message: 'The job token is missing, unknown, ended or revoked.', retryable: false } },
  };
}

/** The provider's HTTP status as a typed kind. */
export function kindForStatus(status: number): ProviderErrorKind {
  if (status === 429) return 'rate_limited';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 500 || status === 502 || status === 503) return 'unavailable';
  if (status === 401 || status === 402 || status === 403) return 'auth';
  if (status >= 400 && status < 500) return 'bad_request';
  return 'unknown';
}
