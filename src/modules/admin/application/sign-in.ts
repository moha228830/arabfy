// The admin host's sign-in (spec 8): the password, then a code of the authenticator app. An admin
// with no second step yet is shown the secret to scan and enrols with the first code it makes; the
// first code accepted becomes the account's second step, and a sheet of recovery codes is shown once.
// Every attempt, wrong password or wrong code, is counted by the identity module's budget.
import { AppError } from '../../../kernel/errors.ts';
import { acceptStep, newSecret, otpauthUri } from '../domain/totp.ts';
import { ADMIN_SESSION_IDLE_MS, RECOVERY_CODE_COUNT } from '../domain/rules.ts';
import { csrfOf, hashSecret, newRecoveryCode, newToken, normalizeRecoveryCode, recoveryHash } from '../domain/secrets.ts';
import type { AdminContext } from './context.ts';
import type { AdminTx } from './ports.ts';

export interface SignInInput {
  readonly email: string;
  readonly password: string;
  readonly ip: string;
  /** The six digits of the authenticator app. */
  readonly code?: string | undefined;
  /** Or one of the recovery codes (spent by use). */
  readonly recoveryCode?: string | undefined;
}

export type SignInResult =
  | { readonly status: 'ok'; readonly sessionToken: string; readonly csrfToken: string; readonly recoveryCodes?: readonly string[] }
  | { readonly status: 'mfa_required' }
  | { readonly status: 'mfa_enrol'; readonly secret: string; readonly otpauthUri: string };

type Second = 'ok' | 'wrong' | 'ask';

/** Checks a typed recovery code against the account's unspent ones; spends the one that matches. */
async function spendRecovery(tx: AdminTx, accountId: string, typed: string, now: Date): Promise<boolean> {
  const normal = normalizeRecoveryCode(typed);
  if (normal === undefined) return false;
  const wanted = recoveryHash(accountId, normal);
  for (const row of await tx.unspentRecoveryCodes(accountId)) {
    if (row.hash === wanted) return tx.spendRecoveryCode(row.id, now);
  }
  return false;
}

export async function signIn(ctx: AdminContext, input: SignInInput): Promise<SignInResult> {
  const now = ctx.clock.now();
  // Filled by the second step while the identity module runs it (a closure's assignments are not tracked by a plain variable).
  const state: { enrolment: { readonly secret: string; readonly email: string } | undefined; codes: readonly string[] | undefined; phase: 'ask' | 'enrol' | undefined } = { enrolment: undefined, codes: undefined, phase: undefined };

  const checked = await ctx.identity.verifyPlatformAdmin({
    email: input.email,
    password: input.password,
    ip: input.ip,
    secondStep: async (accountId): Promise<Second> => {
      const typed = input.code ?? '';
      const asked = typed.trim() !== '' || (input.recoveryCode ?? '').trim() !== '';
      return ctx.store.transaction(async (tx): Promise<Second> => {
        const mfa = await tx.mfa(accountId);
        if (mfa?.confirmedAt === undefined) {
          // No second step yet: show the secret, and accept the first code that proves the app holds it.
          const secret = mfa?.secret ?? newSecret(ctx.random);
          await tx.saveSecret(accountId, secret, now);
          const step = asked ? acceptStep(secret, typed, now) : undefined;
          if (!asked) {
            state.phase = 'enrol';
            state.enrolment = { secret, email: input.email.trim().toLowerCase() };
            return 'ask';
          }
          if (step === undefined || !(await tx.takeStep(accountId, step))) return 'wrong';
          await tx.confirmMfa(accountId, now);
          const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => newRecoveryCode(ctx.random));
          await tx.replaceRecoveryCodes(accountId, codes.map((code) => ({ id: ctx.newId(), hash: recoveryHash(accountId, normalizeRecoveryCode(code) ?? code) })), now);
          state.codes = codes;
          return 'ok';
        }
        if (!asked) {
          state.phase = 'ask';
          return 'ask';
        }
        if (input.code !== undefined && input.code.trim() !== '') {
          const step = acceptStep(mfa.secret, input.code, now);
          return step !== undefined && (await tx.takeStep(accountId, step)) ? 'ok' : 'wrong';
        }
        return (await spendRecovery(tx, accountId, input.recoveryCode ?? '', now)) ? 'ok' : 'wrong';
      });
    },
  });

  if (!checked.complete) {
    if (state.phase === 'enrol' && state.enrolment !== undefined) {
      return { status: 'mfa_enrol', secret: state.enrolment.secret, otpauthUri: otpauthUri(state.enrolment.secret, state.enrolment.email, ctx.issuer) };
    }
    return { status: 'mfa_required' };
  }
  const sessionToken = newToken(ctx.random);
  const tokenHash = hashSecret(sessionToken);
  await ctx.store.transaction((tx) =>
    tx.insertSession({ id: ctx.newId(), accountId: checked.accountId, tokenHash, now, expiresAt: new Date(now.getTime() + ADMIN_SESSION_IDLE_MS) }),
  );
  return { status: 'ok', sessionToken, csrfToken: csrfOf(tokenHash), ...(state.codes === undefined ? {} : { recoveryCodes: state.codes }) };
}

export async function signOut(ctx: AdminContext, sessionToken: string): Promise<void> {
  const now = ctx.clock.now();
  await ctx.store.transaction((tx) => tx.revokeSession(hashSecret(sessionToken), now));
}

/**
 * The kernel's AdminSessionStore: the session behind a cookie token, refreshed by being used, and the
 * platform_admin Principal of an account that still holds the flag. A demoted admin's session is a dead one.
 */
export function adminSessionStore(ctx: AdminContext): { find(token: string): Promise<{ readonly principal: { readonly kind: 'platform_admin'; readonly id: string }; readonly csrfToken: string } | undefined> } {
  return {
    async find(token) {
      if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return undefined;
      const now = ctx.clock.now();
      const tokenHash = hashSecret(token);
      const session = await ctx.store.transaction((tx) => tx.touchSession(tokenHash, now, new Date(now.getTime() + ADMIN_SESSION_IDLE_MS)));
      if (session === undefined) return undefined;
      const principal = await ctx.identity.platformAdminOf(session.accountId);
      if (principal === undefined) {
        await ctx.store.transaction((tx) => tx.revokeSessionsOf(session.accountId, now));
        return undefined;
      }
      return { principal: { kind: 'platform_admin', id: principal.id }, csrfToken: csrfOf(tokenHash) };
    },
  };
}

export function mfaRefused(): AppError {
  return new AppError('forbidden', 'admin.mfa_invalid');
}
