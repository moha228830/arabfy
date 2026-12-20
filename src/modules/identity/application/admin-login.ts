// The first step of the admin host's sign-in (spec 8): the address and password of an
// account that holds the platform-admin flag NOW. It issues no session (the admin host
// has its own, in the admin module) and it owns the attempt budget of the whole sign-in:
// the second step runs inside it, so a wrong code costs a try like a wrong password, and
// a password found by guessing does not buy unlimited guesses at the code. A refusal is
// the one refusal of the merchant sign-in whatever was wrong, so the form says nothing
// about which accounts are admins.
import { isEmailShaped, normalizeEmail } from '../domain/email.ts';
import { MAX_PASSWORD_LENGTH } from '../domain/password-policy.ts';
import type { IdentityContext } from './context.ts';
import { refused } from './errors.ts';
import { assertNotBlocked, attemptKeys, clearAccountFailures, recordFailure } from './limits.ts';

export interface AdminPasswordInput {
  readonly email: string;
  readonly password: string;
  readonly ip: string;
  /**
   * The second step, asked only once the password is right: `ok` ends the sign-in well, `wrong` is
   * a failure counted like a wrong password, `ask` means the person has not been asked yet (nothing is counted or forgiven).
   */
  readonly secondStep: (accountId: string) => Promise<'ok' | 'wrong' | 'ask'>;
}

export interface AdminPasswordResult {
  readonly accountId: string;
  readonly email: string;
  /** False when the second step still has to be asked. */
  readonly complete: boolean;
}

export async function verifyPlatformAdmin(ctx: IdentityContext, input: AdminPasswordInput): Promise<AdminPasswordResult> {
  const email = normalizeEmail(input.email);
  const keys = attemptKeys(input.ip, email);
  await assertNotBlocked(ctx, keys);
  const account = isEmailShaped(email) ? await ctx.store.transaction((tx) => tx.accountByEmail(email)) : undefined;
  const attempt = input.password.length > MAX_PASSWORD_LENGTH * 2 ? '' : input.password;
  const matched = await ctx.hasher.verify(attempt, account?.passwordHash);
  if (account === undefined || !matched || !account.isPlatformAdmin) {
    await recordFailure(ctx, keys);
    throw refused();
  }
  const second = await input.secondStep(account.id);
  if (second === 'wrong') {
    await recordFailure(ctx, keys);
    throw refused();
  }
  if (second === 'ok') await clearAccountFailures(ctx, keys);
  return { accountId: account.id, email: account.email, complete: second === 'ok' };
}
