// Small helpers every payment app uses. No state, no outside reach.
import { timingSafeEqual } from 'node:crypto';
import { createHash } from 'node:crypto';

/** Whether two secrets are equal, in time that does not depend on where they differ (both are hashed first, so lengths do not leak). */
export function sameSecret(given: string, wanted: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(wanted).digest();
  return timingSafeEqual(a, b);
}

/** An integer amount of minor units as the number a JSON API wants; refuses what a number cannot hold exactly. */
export function minorAsNumber(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('amount out of range');
  return Number(amount);
}

export function parseBody(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return undefined;
  }
}

export function dateOf(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}
