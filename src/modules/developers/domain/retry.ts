// Retry and switch-off rules of the deliveries (spec 18.12).
const S = 1000;
const M = 60 * S;
const H = 60 * M;

/** The wait after the nth failed attempt, before jitter: seven waits, so eight attempts over about 23 hours. */
export const RETRY_DELAYS_MS: readonly number[] = [30 * S, 2 * M, 10 * M, 30 * M, 2 * H, 6 * H, 14 * H];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
/** Consecutive failed attempts of an endpoint after which it is switched off. */
export const SWITCH_OFF_AFTER = 20;
const JITTER = 0.2;

/** Undefined when there is no further attempt. `random` is 0 to 1. */
export function retryDelayMs(failedAttempts: number, random: number): number | undefined {
  const base = RETRY_DELAYS_MS[failedAttempts - 1];
  return base === undefined ? undefined : Math.round(base * (1 - JITTER + 2 * JITTER * random));
}
