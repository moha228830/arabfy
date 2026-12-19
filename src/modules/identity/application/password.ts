// Changing the password while signed in (IDN-3): every OTHER session ends, the
// one the person is using stays.
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import { MAX_PASSWORD_LENGTH, checkPassword } from '../domain/password-policy.ts';
import { looksLikeToken } from '../domain/secrets.ts';
import type { IdentityContext } from './context.ts';
import { passwordInvalid, refused, sessionInvalid } from './errors.ts';
import { assertNotBlocked, attemptKeys, clearAccountFailures, recordFailure } from './limits.ts';
import { useSession } from './sessions.ts';

export interface ChangePasswordInput {
  /** The token of the session making the change; it is the one that survives. */
  readonly sessionToken: string;
  readonly currentPassword: string;
  readonly newPassword: string;
  readonly ip: string;
}

export async function changePassword(
  ctx: IdentityContext,
  principal: Principal | undefined,
  input: ChangePasswordInput,
): Promise<void> {
  const who = requirePrincipal(principal);
  const account = await ctx.store.transaction((tx) => tx.accountById(who.id));
  if (account === undefined) throw sessionInvalid();

  const problem = checkPassword(input.newPassword, account.email);
  if (problem !== undefined) throw passwordInvalid(problem);

  // The token must be a live session of this very account, or "all the others" would mean nothing.
  const session = looksLikeToken(input.sessionToken) ? await useSession(ctx, input.sessionToken) : undefined;
  if (session === undefined || session.accountId !== account.id) throw sessionInvalid();

  const keys = attemptKeys(input.ip, account.email);
  await assertNotBlocked(ctx, keys);
  const attempt = input.currentPassword.length > MAX_PASSWORD_LENGTH * 2 ? '' : input.currentPassword;
  if (!(await ctx.hasher.verify(attempt, account.passwordHash))) {
    await recordFailure(ctx, keys);
    throw refused();
  }

  const passwordHash = await ctx.hasher.hash(input.newPassword);
  const now = ctx.clock.now();
  await ctx.store.transaction(async (tx) => {
    await tx.lockAccount(account.id);
    await tx.setPassword(account.id, passwordHash, now);
    await tx.revokeSessionsOf(account.id, now, session.sessionId);
  });
  await clearAccountFailures(ctx, keys);
}
