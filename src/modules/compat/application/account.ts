// /api/me and /api/account/email: the account as the page reads it.
import { randomUUID } from 'node:crypto';
import type { Principal } from '../../../kernel/actor.ts';
import * as words from '../domain/messages.ts';
import type { CompatDeps } from './deps.ts';
import { through } from './failures.ts';
import { bodyOf, stringField } from './input.ts';
import { Refusal } from './refusal.ts';

export interface MeAnswer {
  readonly userId: string;
  readonly email: string;
  readonly role: 'member';
  /** There is no maintenance screen to draw: the page's own switch for it stays off. */
  readonly maintenance: false;
  readonly privileged: false;
}

export interface EmailView {
  readonly mail: true;
  readonly email: string;
  readonly confirmed: boolean;
  readonly pending: boolean;
  /** One per look; the page hands it back to `start`. Nothing here depends on it being remembered. */
  readonly requestKey: string;
  /** There is no welcome credit: the banner's «earns more than notices» line never applies. */
  readonly welcome: 'none';
}

const REQUEST_KEY_MAX = 140;

export async function me(deps: CompatDeps, principal: Principal): Promise<MeAnswer> {
  const account = await through('email', () => deps.identity.me(principal));
  return { userId: account.accountId, email: account.email, role: 'member', maintenance: false, privileged: false };
}

export async function emailView(deps: CompatDeps, principal: Principal): Promise<EmailView> {
  const status = await through('email', () => deps.identity.emailConfirmationStatus(principal));
  return {
    mail: true,
    email: status.email,
    confirmed: status.confirmed,
    pending: status.pending,
    requestKey: `1.${String(deps.clock.now().getTime())}.${randomUUID().replaceAll('-', '')}`,
    welcome: 'none',
  };
}

export async function startEmail(deps: CompatDeps, principal: Principal, raw: unknown): Promise<{ sent: true }> {
  const requestKey = stringField(bodyOf(raw), 'requestKey');
  if (requestKey === undefined || requestKey.length > REQUEST_KEY_MAX) throw new Refusal(400, words.CONFIRMATION_REOPEN);
  await through('email', () => deps.identity.requestEmailConfirmation(principal));
  return { sent: true };
}

export async function verifyEmail(
  deps: CompatDeps,
  principal: Principal,
  raw: unknown,
): Promise<EmailView & { readonly welcomed: false }> {
  const code = (stringField(bodyOf(raw), 'code') ?? '').slice(0, 12);
  await through('email', () => deps.identity.confirmEmail(principal, { code }));
  return { ...(await emailView(deps, principal)), welcomed: false };
}
