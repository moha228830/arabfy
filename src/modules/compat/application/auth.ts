// /api/auth/*: register, login, logout, recover and the recovery sheet, in the
// shapes nobel's page reads (httpServer.ts `/api/auth/*`).
import type { Principal } from '../../../kernel/actor.ts';
import { isAppError } from '../../../kernel/errors.ts';
import type { CompatDeps } from './deps.ts';
import { refusalOf, through } from './failures.ts';
import { bodyOf, stringField, trimmedField } from './input.ts';
import { Refusal } from './refusal.ts';
import * as words from '../domain/messages.ts';

/** Every account is a «member» to this page: the operator's screens are not here. */
const ROLE = 'member';

export interface SessionAnswer {
  readonly sessionToken: string;
  readonly email: string;
  readonly role: typeof ROLE;
}

export interface RegisterAnswer extends SessionAnswer {
  /** Present only when an account was made: a sign-in through this door mints no sheet. */
  readonly recoveryCodes?: readonly string[];
}

export interface RecoverAnswer extends SessionAnswer {
  readonly remaining: number;
}

/** The second-step code the page sends once it was asked for. */
function mfaCodeOf(body: Record<string, unknown>): { readonly mfaCode?: string } {
  const code = trimmedField(body, 'mfaCode');
  return code === '' ? {} : { mfaCode: code.slice(0, 64) };
}

function credentials(raw: unknown): { email: string; password: string; mfaCode?: string } {
  const body = bodyOf(raw);
  const email = trimmedField(body, 'email');
  const password = stringField(body, 'password') ?? '';
  if (email === '') throw new Refusal(400, words.EMAIL_MISSING);
  if (password === '') throw new Refusal(400, words.PASSWORD_MISSING);
  return { email, password, ...mfaCodeOf(body) };
}

export async function login(deps: CompatDeps, raw: unknown, ip: string): Promise<SessionAnswer> {
  const { email, password, mfaCode } = credentials(raw);
  const result = await through('login', () => deps.identity.login({ email, password, ip, ...(mfaCode === undefined ? {} : { mfaCode }) }));
  return { sessionToken: result.sessionToken, email: result.email, role: ROLE };
}

/**
 * Creating an account. Nobel's door is also a sign-in for an address that already
 * exists (a taken address with its own password signs in, no sheet); the identity
 * module refuses a taken address the same way it refuses a wrong password, so
 * the refusal is retried as a sign-in, which is the one sentence either way.
 */
export async function register(deps: CompatDeps, raw: unknown, ip: string): Promise<RegisterAnswer> {
  const { email, password } = credentials(raw);
  try {
    const created = await deps.identity.register({ email, password, ip });
    return { sessionToken: created.sessionToken, email: created.email, role: ROLE, recoveryCodes: created.recoveryCodes };
  } catch (error) {
    if (isAppError(error) && error.code === 'auth.refused') return login(deps, raw, ip);
    throw refusalOf(error, 'register') ?? error;
  }
}

export async function recover(deps: CompatDeps, raw: unknown, ip: string): Promise<RecoverAnswer> {
  const body = bodyOf(raw);
  const email = trimmedField(body, 'email');
  const code = stringField(body, 'code') ?? '';
  const password = stringField(body, 'password') ?? '';
  if (email === '') throw new Refusal(400, words.EMAIL_MISSING);
  if (code === '') throw new Refusal(400, words.RECOVERY_CODE_MISSING);
  if (password === '') throw new Refusal(400, words.NEW_PASSWORD_MISSING);
  const result = await through('recover', () => deps.identity.recover({ email, code, newPassword: password, ip, ...mfaCodeOf(body) }));
  return { sessionToken: result.sessionToken, email: result.email, role: ROLE, remaining: result.remaining };
}

/** A new recovery sheet; the old one stops working. The password is asked again. */
export async function reissueCodes(
  deps: CompatDeps,
  principal: Principal,
  raw: unknown,
  ip: string,
): Promise<{ readonly recoveryCodes: readonly string[] }> {
  const password = stringField(bodyOf(raw), 'password') ?? '';
  if (password === '') throw new Refusal(400, words.CURRENT_PASSWORD_MISSING);
  const issued = await through('codes', () => deps.identity.regenerateRecoveryCodes(principal, { password, ip }));
  return { recoveryCodes: issued.recoveryCodes };
}

/** Never fails, and answers the same for a token that is already dead: a sign-out that fails is one the person believes happened. */
export async function logout(deps: CompatDeps, token: string | undefined): Promise<{ signedOut: true }> {
  if (token !== undefined) await deps.identity.logout(token);
  return { signedOut: true };
}
