// The failed-attempt budget (IDN-4). Per key (an address, or an account) a
// window counts failures; the failure that reaches the maximum blocks the key
// for a while, and the next attempt, right or wrong, is refused. Time comes in
// as an argument: nothing here reads a clock.

export interface AttemptPolicy {
  /** Failures that block: the one after this many is refused. */
  readonly maxFailures: number;
  /** Failures older than this are forgotten. */
  readonly windowMs: number;
  /** How long a key stays blocked once it reaches the maximum. */
  readonly blockMs: number;
}

export const DEFAULT_ATTEMPT_POLICY: AttemptPolicy = {
  maxFailures: 5,
  windowMs: 15 * 60 * 1000,
  blockMs: 15 * 60 * 1000,
};

export interface AttemptState {
  readonly failures: number;
  readonly windowStartedAt: Date;
  readonly blockedUntil: Date | undefined;
}

/** Seconds to wait if the key is blocked at `now`, otherwise undefined. */
export function blockedSeconds(state: AttemptState | undefined, now: Date): number | undefined {
  const until = state?.blockedUntil;
  if (until === undefined || until.getTime() <= now.getTime()) return undefined;
  return Math.ceil((until.getTime() - now.getTime()) / 1000);
}

/** The state after one more failure at `now`. A blocked key does not change: refusals never extend a block. */
export function afterFailure(state: AttemptState | undefined, now: Date, policy: AttemptPolicy): AttemptState {
  if (state !== undefined && blockedSeconds(state, now) !== undefined) return state;
  const fresh = state === undefined || state.windowStartedAt.getTime() + policy.windowMs <= now.getTime();
  const failures = fresh ? 1 : state.failures + 1;
  return {
    failures,
    windowStartedAt: fresh ? now : state.windowStartedAt,
    blockedUntil: failures >= policy.maxFailures ? new Date(now.getTime() + policy.blockMs) : undefined,
  };
}
