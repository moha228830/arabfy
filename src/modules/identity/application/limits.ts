// The attempt budget around every credential check (IDN-4): a key per caller
// address and a key per account. The account key is a hash of the normalised
// address, so an address nobody registered is limited the same as one that
// exists, and the table holds no e-mail.
import { afterFailure, blockedSeconds, type AttemptPolicy } from '../domain/attempts.ts';
import { hashSecret } from '../domain/secrets.ts';
import type { IdentityContext } from './context.ts';
import { rateLimited } from './errors.ts';
import type { AttemptKind } from './ports.ts';

export interface AttemptKey {
  readonly kind: AttemptKind;
  readonly subject: string;
}

/** Both keys of one attempt: where it came from, and whom it is about. The address key is always first (lock order). */
export function attemptKeys(ip: string, normalizedEmail: string): readonly AttemptKey[] {
  const address = ip.trim().toLowerCase().slice(0, 64);
  return [
    { kind: 'ip', subject: address === '' ? 'unknown' : address },
    { kind: 'account', subject: hashSecret(`account:${normalizedEmail}`) },
  ];
}

/** Refuses with a wait when either key is blocked. Read only: a refused attempt never extends a block. */
export async function assertNotBlocked(ctx: IdentityContext, keys: readonly AttemptKey[]): Promise<void> {
  const now = ctx.clock.now();
  const waits = await ctx.store.transaction(async (tx) => {
    const found: number[] = [];
    for (const key of keys) {
      const wait = blockedSeconds(await tx.attemptState(key.kind, key.subject), now);
      if (wait !== undefined) found.push(wait);
    }
    return found;
  });
  if (waits.length > 0) throw rateLimited(Math.max(...waits));
}

/** Counts one failure against every key, in one transaction, under row locks so parallel failures all count. */
export async function recordFailure(ctx: IdentityContext, keys: readonly AttemptKey[]): Promise<void> {
  const now = ctx.clock.now();
  const policy: AttemptPolicy = ctx.attempts;
  await ctx.store.transaction(async (tx) => {
    for (const key of keys) {
      const current = await tx.lockAttempt(key.kind, key.subject, now);
      await tx.saveAttempt(key.kind, key.subject, afterFailure(current, now, policy));
    }
  });
}

/** A success forgets the account's failures. The address's are left to age out: one good login proves nothing about who else is at that address. */
export async function clearAccountFailures(ctx: IdentityContext, keys: readonly AttemptKey[]): Promise<void> {
  await ctx.store.transaction(async (tx) => {
    for (const key of keys) if (key.kind === 'account') await tx.clearAttempt(key.kind, key.subject);
  });
}
