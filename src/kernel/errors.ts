// The one error type every use case throws (spec §15). `kind` decides the HTTP
// status and whether a caller may retry; `code` is a stable English identifier
// for machines; the human message is looked up from `code` in the caller's
// language at the HTTP edge, never written here.

export type ErrorKind =
  | 'invalid' // input failed validation: 400
  | 'unprocessable' // well formed, but cannot be applied as sent (e.g. a reused idempotency key): 422
  | 'unauthenticated' // no valid session: 401
  | 'forbidden' // authenticated but not allowed: 403
  | 'not_found' // absent, or belongs to another store: 404
  | 'conflict' // state changed under us, or a duplicate: 409
  | 'limit' // a plan or abuse limit was reached: 429 or 403
  | 'unavailable' // a dependency is down; retrying later may work: 503
  | 'internal'; // a bug: 500

export interface AppErrorOptions {
  readonly details?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
}

export class AppError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(kind: ErrorKind, code: string, options: AppErrorOptions = {}) {
    super(code, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.kind = kind;
    this.code = code;
    this.details = options.details;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}
