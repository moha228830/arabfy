// Account recovery with one-time recovery codes (spec section 8, IDN-7), and
// issuing a fresh sheet. Recovery is a password oracle (anybody may call it
// with an address), so every failure is the same refusal, every attempt counts
// against the budget, and the work does not depend on whether the account exists.
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import { isEmailShaped, normalizeEmail } from '../domain/email.ts';
import { checkPassword, MAX_PASSWORD_LENGTH } from '../domain/password-policy.ts';
import {
  RECOVERY_CODE_LENGTH,
  newRecoveryCodes,
  RECOVERY_CODE_COUNT,
  hashRecoveryCode,
  verifyRecoveryCode,
  normalizeRecoveryCode,
} from '../domain/recovery-code.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { IdentityContext } from './context.ts';
import type { LiveRecoveryCode } from './ports.ts';
import { emailInvalid, mfaRefused, mfaRequired, passwordInvalid, refused, sessionInvalid } from './errors.ts';
import { checkSecondStep } from './mfa.ts';
import { assertNotBlocked, attemptKeys, clearAccountFailures, recordFailure } from './limits.ts';
import { issueSession } from './sessions.ts';

export interface RecoverInput {
  readonly email: string;
  /** One line of the sheet, in any case and with or without dashes. */
  readonly code: string;
  readonly newPassword: string;
  readonly ip: string;
  /** The second step, for an account that has it on: a password recovery code alone is not enough (spec 18.13). */
  readonly mfaCode?: string | undefined;
}

export interface RecoverResult {
  readonly accountId: string;
  readonly email: string;
  /** Shown once. Every older session is gone. */
  readonly sessionToken: string;
  /** Unused codes left on the sheet. */
  readonly remaining: number;
}


/**
 * The row of the code that `typed` is, among the account's live ones. At least a
 * full sheet's worth of derivations run, and none is skipped once a code
 * matched, so the time does not say whether the account exists, how many codes
 * it has left or which one was typed. There is deliberately no early exit.
 */
async function matchingCodeId(typed: string, live: readonly LiveRecoveryCode[]): Promise<string | undefined> {
  let matched: string | undefined;
  for (let i = 0; i < Math.max(RECOVERY_CODE_COUNT, live.length); i += 1) {
    const slot = live[i];
    const ok = await verifyRecoveryCode(typed, slot?.codeHash);
    if (ok && slot !== undefined && matched === undefined) matched = slot.id;
  }
  return matched;
}
export async function recover(ctx: IdentityContext, input: RecoverInput): Promise<RecoverResult> {
  const email = normalizeEmail(input.email);
  if (!isEmailShaped(email)) throw emailInvalid();
  const code = normalizeRecoveryCode(input.code);
  // Facts about the caller's own bytes: answering early reveals nothing about the platform.
  if (code.length !== RECOVERY_CODE_LENGTH) throw new AppError('invalid', 'recovery.code_malformed');
  const problem = checkPassword(input.newPassword, email);
  if (problem !== undefined) throw passwordInvalid(problem);

  const keys = attemptKeys(input.ip, email);
  await assertNotBlocked(ctx, keys);

  // Always done, found or not, so a stopwatch cannot tell an account from none.
  const passwordHash = await ctx.hasher.hash(input.newPassword);
  const now = ctx.clock.now();

  // The account's live codes are read first and checked outside any lock: each
  // check is a scrypt derivation, and a transaction holding the account must not
  // wait on five of them.
  const live = await ctx.store.transaction(async (tx) => {
    const found = await tx.accountByEmail(email);
    return found === undefined ? undefined : { accountId: found.id, codes: await tx.liveRecoveryCodes(found.id) };
  });
  const matchedId = await matchingCodeId(code, live?.codes ?? []);

  // Before the sheet's code is spent: asking for the second step must not cost the person that code.
  if (live !== undefined && matchedId !== undefined) {
    const second = await checkSecondStep(ctx, live.accountId, input.mfaCode);
    if (second === 'ask') throw mfaRequired();
    if (second === 'wrong') {
      await recordFailure(ctx, keys);
      throw mfaRefused();
    }
  }

  const result = await ctx.store.transaction(async (tx): Promise<RecoverResult | undefined> => {
    if (live === undefined || matchedId === undefined) return undefined;
    const account = await tx.lockAccount(live.accountId);
    if (account === undefined) return undefined;
    // One statement decides: of any number of parallel tries with a code, exactly one is spent.
    if (!(await tx.spendRecoveryCode(account.id, matchedId, now))) return undefined;
    await tx.setPassword(account.id, passwordHash, now);
    // Before the new session exists, or this would revoke it.
    await tx.revokeSessionsOf(account.id, now);
    const sessionToken = await issueSession(ctx, tx, account.id);
    return {
      accountId: account.id,
      email: account.email,
      sessionToken,
      remaining: await tx.countLiveRecoveryCodes(account.id),
    };
  });

  if (result === undefined) {
    await recordFailure(ctx, keys);
    throw refused();
  }
  await clearAccountFailures(ctx, keys);
  return result;
}

export interface RegenerateInput {
  /** The account's current password: a session alone must not be enough to print a sheet that never expires. */
  readonly password: string;
  readonly ip: string;
}

export async function regenerateRecoveryCodes(
  ctx: IdentityContext,
  principal: Principal | undefined,
  input: RegenerateInput,
): Promise<{ readonly recoveryCodes: readonly string[] }> {
  const who = requirePrincipal(principal);
  const account = await ctx.store.transaction((tx) => tx.accountById(who.id));
  if (account === undefined) throw sessionInvalid();

  const keys = attemptKeys(input.ip, account.email);
  await assertNotBlocked(ctx, keys);
  const attempt = input.password.length > MAX_PASSWORD_LENGTH * 2 ? '' : input.password;
  if (!(await ctx.hasher.verify(attempt, account.passwordHash))) {
    await recordFailure(ctx, keys);
    throw refused();
  }

  const codes = newRecoveryCodes();
  const codeHashes = await Promise.all(codes.map(hashRecoveryCode));
  const now = ctx.clock.now();
  await ctx.store.transaction(async (tx) => {
    // Two issues at once take turns, or both sheets would stay alive.
    await tx.lockAccount(account.id);
    await tx.revokeRecoveryCodes(account.id, now);
    await tx.insertRecoveryCodes(
      account.id,
      codeHashes,
      now,
      codes.map(() => ctx.newId()),
    );
  });
  await clearAccountFailures(ctx, keys);
  return { recoveryCodes: codes };
}
