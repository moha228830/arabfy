// Telling a database that is busy or gone from a bug (spec 15). The first is
// the dependency's trouble and may pass in a moment: the visitor is asked to
// come back (503). The second is ours and stays a 500.
//
// Under overload Postgres cancels a statement that ran past its limit
// (SQLSTATE 57014), refuses connections (53300) or drops them (57P0x, 08xxx),
// and the sockets reset or time out. The render's own timer is meant to fire
// first, but it runs on a main thread that can be late, and then the database's
// cancel arrives instead: the same overload, a different error.

const SQLSTATE = /^[0-9A-Z]{5}$/u;
/** Operator intervention (cancel, shutdown), insufficient resources (too many clients), connection exceptions. */
const TRANSIENT_CLASSES = ['57', '53', '08'];
/** A lock the statement could not take in time, and a transaction the server asks to try again. */
const TRANSIENT_STATES: ReadonlySet<string> = new Set(['55P03', '40001', '40P01']);
const TRANSIENT_ERRNO: ReadonlySet<string> = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ECONNABORTED', 'EHOSTUNREACH']);
/** Errors `pg` and `pg-pool` raise with a message and no code. */
const TRANSIENT_MESSAGES = [/connection terminated/iu, /timeout exceeded when trying to connect/iu, /connection error/iu, /client has encountered/iu];

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' ? error.code : undefined;
}

function inner(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('originalError' in error && error.originalError !== undefined) return error.originalError;
  return 'cause' in error ? error.cause : undefined;
}

function isTransientLink(error: unknown): boolean {
  const code = codeOf(error);
  if (code !== undefined) {
    if (TRANSIENT_ERRNO.has(code)) return true;
    if (SQLSTATE.test(code) && (TRANSIENT_STATES.has(code) || TRANSIENT_CLASSES.some((cls) => code.startsWith(cls)))) return true;
    return false;
  }
  return error instanceof Error && TRANSIENT_MESSAGES.some((pattern) => pattern.test(error.message));
}

/** True when `error`, or the error it wraps (liquidjs wraps what a getter throws), is the database being busy or gone. */
export function isTransientDataError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined; depth += 1) {
    if (isTransientLink(current)) return true;
    current = inner(current);
  }
  return false;
}
