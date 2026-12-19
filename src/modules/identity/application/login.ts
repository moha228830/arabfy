// Sign-in. One refusal for a wrong password and for an address with no
// account, and the same amount of work for both.
import { isEmailShaped, normalizeEmail } from '../domain/email.ts';
import { MAX_PASSWORD_LENGTH } from '../domain/password-policy.ts';
import type { IdentityContext } from './context.ts';
import { refused } from './errors.ts';
import { assertNotBlocked, attemptKeys, clearAccountFailures, recordFailure } from './limits.ts';
import { issueSession } from './sessions.ts';

export interface LoginInput {
  readonly email: string;
  readonly password: string;
  readonly ip: string;
}

export interface LoginResult {
  readonly accountId: string;
  readonly email: string;
  /** Shown once. */
  readonly sessionToken: string;
}

export async function login(ctx: IdentityContext, input: LoginInput): Promise<LoginResult> {
  const email = normalizeEmail(input.email);
  const keys = attemptKeys(input.ip, email);
  await assertNotBlocked(ctx, keys);

  const account = isEmailShaped(email) ? await ctx.store.transaction((tx) => tx.accountByEmail(email)) : undefined;
  // Never governed by the password policy (an older password must keep working), but bounded in size.
  const attempt = input.password.length > MAX_PASSWORD_LENGTH * 2 ? '' : input.password;
  const matched = await ctx.hasher.verify(attempt, account?.passwordHash);
  if (account === undefined || !matched) {
    await recordFailure(ctx, keys);
    throw refused();
  }

  await clearAccountFailures(ctx, keys);
  const sessionToken = await ctx.store.transaction((tx) => issueSession(ctx, tx, account.id));
  return { accountId: account.id, email: account.email, sessionToken };
}
