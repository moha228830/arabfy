// The refusals of this module. Codes are stable identifiers; the words are the
// HTTP edge's. Nothing here takes a secret as an argument, so none can leak.
import { AppError } from '../../../kernel/errors.ts';
import type { PasswordProblem } from '../domain/password-policy.ts';

/**
 * ONE refusal for a wrong password, an address with no account, an address
 * already registered, and a wrong or spent recovery code. Telling them apart
 * turns the form into a directory of who has an account (nobel's reasoning).
 */
export function refused(): AppError {
  return new AppError('unauthenticated', 'auth.refused');
}

export function rateLimited(retryAfterSeconds: number): AppError {
  return new AppError('limit', 'auth.rate_limited', { details: { retryAfterSeconds } });
}

export function inviteOnly(): AppError {
  return new AppError('forbidden', 'signup.invite_only');
}

export function emailInvalid(): AppError {
  return new AppError('invalid', 'email.invalid');
}

export function passwordInvalid(problem: PasswordProblem): AppError {
  return new AppError('invalid', `password.${problem}`);
}

/** The password was right and the account has two-step sign-in on: a code is asked (spec 18.13). */
export function mfaRequired(): AppError {
  return new AppError('unauthenticated', 'auth.mfa_required');
}

/** A wrong or already used code. It counts against the same budget as a wrong password. */
export function mfaRefused(): AppError {
  return new AppError('unauthenticated', 'auth.mfa_invalid');
}

export function sessionInvalid(): AppError {
  return new AppError('unauthenticated', 'session.invalid');
}

export function adminOnly(): AppError {
  return new AppError('forbidden', 'identity.admin_only');
}
