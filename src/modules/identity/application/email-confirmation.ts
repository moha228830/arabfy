// Proving the account's own address with a six-digit code (spec section 8).
// Nobody chooses where it goes: always the address on the account. The code
// lives 30 minutes, dies after five wrong tries, and is stored as a hash
// salted with the account id. At most five are sent an hour.
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import {
  EMAIL_CODE_MAX_WRONG_TRIES,
  EMAIL_CODE_MS,
  EMAIL_CODE_SENDS_PER_HOUR,
  HOUR_MS,
} from '../domain/rules.ts';
import { hashSecret, newSixDigitCode, sameHash } from '../domain/secrets.ts';
import type { IdentityContext } from './context.ts';
import { sessionInvalid } from './errors.ts';
import type { AccountRecord } from './ports.ts';

export interface EmailConfirmationStatus {
  readonly email: string;
  readonly confirmed: boolean;
  /** A code was sent and can still be used. */
  readonly pending: boolean;
}

function codeRefused(): AppError {
  return new AppError('invalid', 'email_confirmation.code_refused');
}

function codeHash(accountId: string, code: string): string {
  return hashSecret(`${accountId}:${code}`);
}

async function accountOf(ctx: IdentityContext, principal: Principal | undefined): Promise<AccountRecord> {
  const who = requirePrincipal(principal);
  const account = await ctx.store.transaction((tx) => tx.accountById(who.id));
  if (account === undefined) throw sessionInvalid();
  return account;
}

export async function emailConfirmationStatus(
  ctx: IdentityContext,
  principal: Principal | undefined,
): Promise<EmailConfirmationStatus> {
  const account = await accountOf(ctx, principal);
  const now = ctx.clock.now();
  const pending = await ctx.store.transaction((tx) => tx.pendingConfirmation(account.id, now));
  // A code that has used up its tries is as good as gone.
  const usable = pending !== undefined && pending.attempts < EMAIL_CODE_MAX_WRONG_TRIES;
  return { email: account.email, confirmed: account.emailConfirmedAt !== undefined, pending: usable };
}

export async function requestEmailConfirmation(ctx: IdentityContext, principal: Principal | undefined): Promise<void> {
  const account = await accountOf(ctx, principal);
  if (account.emailConfirmedAt !== undefined) throw new AppError('conflict', 'email_confirmation.already_confirmed');

  const now = ctx.clock.now();
  const code = newSixDigitCode(ctx.random);
  const id = ctx.newId();
  const expiresAt = new Date(now.getTime() + EMAIL_CODE_MS);
  const allowed = await ctx.store.transaction(async (tx) => {
    // Locked, so two requests at once cannot both slip under the hourly cap.
    await tx.lockAccount(account.id);
    if ((await tx.confirmationsSince(account.id, new Date(now.getTime() - HOUR_MS))) >= EMAIL_CODE_SENDS_PER_HOUR) {
      return false;
    }
    await tx.endConfirmations(account.id, now);
    await tx.insertConfirmation({ id, accountId: account.id, codeHash: codeHash(account.id, code), createdAt: now, expiresAt });
    return true;
  });
  if (!allowed) throw new AppError('limit', 'email_confirmation.too_many_requests');

  try {
    await ctx.mail.sendConfirmationCode({ to: account.email, code, expiresAt });
  } catch {
    // The reason stays with the mail adapter's own log; the caller learns only that it did not go.
    await ctx.store.transaction((tx) => tx.endConfirmations(account.id, ctx.clock.now()));
    throw new AppError('unavailable', 'email_confirmation.send_failed');
  }
}

export interface ConfirmEmailInput {
  readonly code: string;
}

type Outcome = 'confirmed' | 'refused';

export async function confirmEmail(
  ctx: IdentityContext,
  principal: Principal | undefined,
  input: ConfirmEmailInput,
): Promise<void> {
  const account = await accountOf(ctx, principal);
  if (account.emailConfirmedAt !== undefined) throw new AppError('conflict', 'email_confirmation.already_confirmed');
  // Not six digits: refused without a database read, and without spending a try.
  if (!/^[0-9]{6}$/.test(input.code)) throw codeRefused();

  const now = ctx.clock.now();
  const outcome = await ctx.store.transaction(async (tx): Promise<Outcome> => {
    const pending = await tx.pendingConfirmation(account.id, now);
    if (pending === undefined || pending.attempts >= EMAIL_CODE_MAX_WRONG_TRIES) return 'refused';
    if (!sameHash(pending.codeHash, codeHash(account.id, input.code))) {
      // Kept even though the call fails: the count is what limits guessing.
      await tx.addConfirmationAttempt(pending.id);
      return 'refused';
    }
    await tx.endConfirmations(account.id, now);
    await tx.markEmailConfirmed(account.id, now);
    return 'confirmed';
  });
  if (outcome === 'refused') throw codeRefused();
}
