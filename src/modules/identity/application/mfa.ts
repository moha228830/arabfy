// Two-step sign-in of an account (spec 18.13): an authenticator app's code after the password, ten one-time recovery
// codes, and nothing readable once enrolment is done. The code itself is the kernel's (RFC 6238), the same the platform
// admin's second step uses; the recovery codes are the account's own kind (salted scrypt, spec 8). A code is taken once:
// the step it matched is moved forward in the database. Wrong codes count against the same budget as wrong passwords.
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { acceptStep, newSecret, otpauthUri } from '../../../kernel/totp.ts';
import { MAX_PASSWORD_LENGTH } from '../domain/password-policy.ts';
import { hashRecoveryCode, newRecoveryCode, normalizeRecoveryCode, verifyRecoveryCode, RECOVERY_CODE_LENGTH } from '../domain/recovery-code.ts';
import type { IdentityContext } from './context.ts';
import { refused, sessionInvalid } from './errors.ts';
import { assertNotBlocked, attemptKeys, clearAccountFailures, recordFailure } from './limits.ts';
import type { AccountRecord } from './ports.ts';

export const MFA_RECOVERY_CODE_COUNT = 10;
/** The name an authenticator app shows beside the account. */
export const MFA_ISSUER = 'Arabfy';

export interface MfaStatus {
  readonly enabled: boolean;
  /** Unspent recovery codes, while it is on. */
  readonly recoveryCodesLeft: number;
}

export interface MfaEnrolment {
  /** The secret as text, shown during enrolment only. */
  readonly secret: string;
  readonly otpauthUri: string;
  /** The same address as a QR picture (SVG), when the server can draw it. */
  readonly qrSvg: string | null;
}

export type SecondStep = 'off' | 'ask' | 'ok' | 'wrong';

/** A code typed at sign-in: six digits from the app, or one of the recovery codes (spent by use). Spaces and dashes are ignored. */
export async function checkSecondStep(ctx: IdentityContext, accountId: string, typed: string | undefined): Promise<SecondStep> {
  const record = await ctx.store.mfa((tx) => tx.get(accountId));
  if (record?.confirmedAt === undefined) return 'off';
  const code = (typed ?? '').trim();
  if (code === '') return 'ask';
  const step = acceptStep(record.secret, code, ctx.clock.now());
  if (step !== undefined) return (await ctx.store.mfa((tx) => tx.takeStep(accountId, step))) ? 'ok' : 'wrong';
  return (await spendRecovery(ctx, accountId, code)) ? 'ok' : 'wrong';
}

async function spendRecovery(ctx: IdentityContext, accountId: string, typed: string): Promise<boolean> {
  if (normalizeRecoveryCode(typed).length !== RECOVERY_CODE_LENGTH) return false;
  // Read first and checked outside any lock: every check is a scrypt derivation.
  const live = await ctx.store.mfa((tx) => tx.liveRecoveryCodes(accountId));
  let matched: string | undefined;
  for (let i = 0; i < Math.max(MFA_RECOVERY_CODE_COUNT, live.length); i += 1) {
    const slot = live[i];
    const ok = await verifyRecoveryCode(typed, slot?.codeHash);
    if (ok && slot !== undefined && matched === undefined) matched = slot.id;
  }
  if (matched === undefined) return false;
  const id = matched;
  return ctx.store.mfa((tx) => tx.spendRecoveryCode(accountId, id, ctx.clock.now()));
}

async function accountOf(ctx: IdentityContext, principal: Principal | undefined): Promise<AccountRecord> {
  const who = requirePrincipal(principal);
  const account = await ctx.store.transaction((tx) => tx.accountById(who.id));
  if (account === undefined) throw sessionInvalid();
  return account;
}

/** A session alone must not be enough to change the second step: the password is asked, inside the attempt budget. */
async function checkPassword(ctx: IdentityContext, account: AccountRecord, password: string, ip: string): Promise<ReturnType<typeof attemptKeys>> {
  const keys = attemptKeys(ip, account.email);
  await assertNotBlocked(ctx, keys);
  const attempt = password.length > MAX_PASSWORD_LENGTH * 2 ? '' : password;
  if (!(await ctx.hasher.verify(attempt, account.passwordHash))) {
    await recordFailure(ctx, keys);
    throw refused();
  }
  return keys;
}

export async function mfaStatus(ctx: IdentityContext, principal: Principal | undefined): Promise<MfaStatus> {
  const account = await accountOf(ctx, principal);
  return ctx.store.mfa(async (tx) => {
    const enabled = (await tx.enabledAmong([account.id])).includes(account.id);
    return { enabled, recoveryCodesLeft: enabled ? (await tx.liveRecoveryCodes(account.id)).length : 0 };
  });
}

/** Those of these accounts that have it on (what a store that requires it asks). */
export async function mfaEnabledAmong(ctx: IdentityContext, accountIds: readonly string[]): Promise<ReadonlySet<string>> {
  if (accountIds.length === 0) return new Set();
  return new Set(await ctx.store.mfa((tx) => tx.enabledAmong(accountIds)));
}

export async function startMfa(ctx: IdentityContext, principal: Principal | undefined, input: { readonly password: string; readonly ip: string }): Promise<MfaEnrolment> {
  const account = await accountOf(ctx, principal);
  const keys = await checkPassword(ctx, account, input.password, input.ip);
  await clearAccountFailures(ctx, keys);
  const secret = newSecret(ctx.random);
  if (!(await ctx.store.mfa((tx) => tx.saveSecret(account.id, secret, ctx.clock.now())))) throw new AppError('conflict', 'mfa.already_on');
  const uri = otpauthUri(secret, account.email, MFA_ISSUER);
  return { secret, otpauthUri: uri, qrSvg: ctx.qr?.(uri) ?? null };
}

/** The first code from the app turns it on; the recovery codes are shown in this answer and never again. */
export async function confirmMfa(ctx: IdentityContext, principal: Principal | undefined, input: { readonly code: string; readonly ip: string }): Promise<{ readonly recoveryCodes: readonly string[] }> {
  const account = await accountOf(ctx, principal);
  const keys = attemptKeys(input.ip, account.email);
  await assertNotBlocked(ctx, keys);
  const record = await ctx.store.mfa((tx) => tx.get(account.id));
  if (record === undefined) throw new AppError('conflict', 'mfa.not_started');
  if (record.confirmedAt !== undefined) throw new AppError('conflict', 'mfa.already_on');
  const step = acceptStep(record.secret, input.code, ctx.clock.now());
  if (step === undefined) {
    await recordFailure(ctx, keys);
    throw new AppError('invalid', 'mfa.code_wrong');
  }
  const codes = Array.from({ length: MFA_RECOVERY_CODE_COUNT }, () => newRecoveryCode());
  const hashed = await Promise.all(codes.map(async (code) => ({ id: ctx.newId(), codeHash: await hashRecoveryCode(code) })));
  const now = ctx.clock.now();
  await ctx.store.mfa(async (tx) => {
    if (!(await tx.takeStep(account.id, step))) throw new AppError('invalid', 'mfa.code_wrong');
    await tx.confirm(account.id, now);
    await tx.replaceRecoveryCodes(account.id, hashed, now);
  });
  await clearAccountFailures(ctx, keys);
  return { recoveryCodes: codes };
}

/** Turning it off asks for the password and a code. Sessions already open stay open. */
export async function disableMfa(ctx: IdentityContext, principal: Principal | undefined, input: { readonly password: string; readonly code: string; readonly ip: string }): Promise<void> {
  const account = await accountOf(ctx, principal);
  const keys = await checkPassword(ctx, account, input.password, input.ip);
  const second = await checkSecondStep(ctx, account.id, input.code);
  if (second === 'off') throw new AppError('conflict', 'mfa.not_on');
  if (second !== 'ok') {
    await recordFailure(ctx, keys);
    throw new AppError('invalid', 'mfa.code_wrong');
  }
  await ctx.store.mfa((tx) => tx.disable(account.id, ctx.clock.now()));
  await clearAccountFailures(ctx, keys);
}
