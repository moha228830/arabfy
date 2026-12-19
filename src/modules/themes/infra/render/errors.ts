// Failures the renderer raises on purpose. liquidjs wraps whatever a tag or a
// getter throws in its own RenderError, so `failureOf` digs the original out.
import type { RenderFailure } from '../../domain/render-types.ts';
import { isTransientDataError } from './transient.ts';

export class RenderAbort extends Error {
  readonly failure: RenderFailure;

  constructor(failure: RenderFailure) {
    super(failure.kind === 'liquid' ? failure.message : failure.kind);
    this.name = 'RenderAbort';
    this.failure = failure;
  }
}

export function liquidAbort(message: string, file?: string): RenderAbort {
  return new RenderAbort({ kind: 'liquid', message, file });
}

function inner(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return undefined;
  if ('originalError' in error && error.originalError !== undefined) return error.originalError;
  return "cause" in error ? error.cause : undefined;
}

/** The deliberate failure inside `error`, however deep liquidjs wrapped it. */
export function findAbort(error: unknown): RenderAbort | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined; depth += 1) {
    if (current instanceof RenderAbort) return current;
    current = inner(current);
  }
  return undefined;
}

function fileOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('token' in error)) return undefined;
  const token: unknown = error.token;
  if (typeof token !== 'object' || token === null || !('file' in token)) return undefined;
  return typeof token.file === 'string' ? token.file : undefined;
}

/** liquidjs' render limit is a deadline on wall-clock time, so it reads `template render limit exceeded`. */
const RENDER_LIMIT = /template render limit exceeded/u;

function hitRenderLimit(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current !== undefined; depth += 1) {
    if (current instanceof Error && RENDER_LIMIT.test(current.message)) return true;
    current = inner(current);
  }
  return false;
}

/** Any thrown value, as the failure the caller sees. */
export function toFailure(error: unknown): RenderFailure {
  const abort = findAbort(error);
  if (abort !== undefined) return abort.failure;
  // Running out of liquidjs' own render limit is running out of time, the same as the external timer:
  // it counts the wait for the database too, so under load it is the first to go, and is no fault of the theme.
  if (hitRenderLimit(error)) return { kind: 'timeout' };
  const message = error instanceof Error ? error.message : String(error);
  // A database that is busy or gone is not the theme's error, however deep liquidjs buried it.
  if (isTransientDataError(error)) return { kind: 'data', message, transient: true };
  return { kind: 'liquid', message, file: fileOf(error) };
}
