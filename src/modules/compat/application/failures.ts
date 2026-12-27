// Turns the identity and stores refusals (stable English codes) into nobel's
// sentences and statuses, where the page prints the server's words verbatim. A
// code that has no sentence here is not translated: the kernel answers it in its
// own words, which is still `{ error }` on /api.
import { isAppError } from '../../../kernel/errors.ts';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../../identity/index.ts';
import * as words from '../domain/messages.ts';
import { Refusal } from './refusal.ts';

/** The door a refusal came through: the same code reads differently at each. */
export type Door = 'login' | 'register' | 'recover' | 'codes' | 'email' | 'project';

const SUBDOMAIN_MIN = 3;
const SUBDOMAIN_MAX = 40;

function minutesOf(details: Readonly<Record<string, unknown>> | undefined): number {
  const seconds = details?.['retryAfterSeconds'];
  return typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds / 60)) : 1;
}

function retrySecondsOf(details: Readonly<Record<string, unknown>> | undefined): number | undefined {
  const seconds = details?.['retryAfterSeconds'];
  return typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : undefined;
}

/** What the caller typed, for the few sentences that depend on it. */
export interface Typed {
  readonly name?: string;
  readonly slug?: string;
}

function nameRefusal(typed: Typed): Refusal {
  const empty = (typed.name ?? '').trim() === '';
  return new Refusal(400, empty ? words.NAME_EMPTY : words.NAME_TOO_LONG);
}

function slugLengthRefusal(typed: Typed): Refusal {
  const short = (typed.slug ?? '').length < SUBDOMAIN_MIN;
  return new Refusal(400, short ? words.slugTooShort(SUBDOMAIN_MIN) : words.slugTooLong(SUBDOMAIN_MAX));
}

/** The refusal for an error, or undefined when the page has no sentence for it. */
export function refusalOf(error: unknown, door: Door, typed: Typed = {}): Refusal | undefined {
  if (!isAppError(error)) return undefined;
  const { code, details } = error;
  switch (code) {
    case 'auth.refused':
      if (door === 'recover') return new Refusal(401, words.RECOVERY_REFUSAL);
      // A wrong password asked again for a sheet must not end the session the page holds (nobel's own rule for confirmations).
      return new Refusal(door === 'codes' ? 403 : 401, words.CREDENTIAL_REFUSAL);
    case 'auth.mfa_required':
      return new Refusal(401, words.MFA_ASK, undefined, 'mfa_required');
    case 'auth.mfa_invalid':
      return new Refusal(401, words.MFA_WRONG, undefined, 'mfa_required');
    case 'signup.invite_only':
      return new Refusal(401, words.CREDENTIAL_REFUSAL);
    case 'auth.rate_limited':
      return new Refusal(429, words.tooManyAttempts(minutesOf(details)), retrySecondsOf(details));
    case 'email.invalid':
      return new Refusal(400, words.EMAIL_INVALID);
    case 'recovery.code_malformed':
      return new Refusal(400, words.recoveryCodeMalformed());
    case 'password.too_short':
      return new Refusal(400, words.passwordTooShort(MIN_PASSWORD_LENGTH));
    case 'password.too_long':
      return new Refusal(400, words.passwordTooLong(MAX_PASSWORD_LENGTH));
    case 'password.too_common':
      return new Refusal(400, words.PASSWORD_TOO_COMMON);
    case 'password.same_as_email':
      return new Refusal(400, words.PASSWORD_IS_EMAIL);
    case 'session.invalid':
      return new Refusal(401, words.ACCOUNT_GONE);
    case 'email_confirmation.code_refused':
      return new Refusal(400, words.CONFIRMATION_CODE_WRONG);
    case 'email_confirmation.too_many_requests':
      return new Refusal(429, words.CONFIRMATION_TOO_MANY);
    case 'email_confirmation.send_failed':
      return new Refusal(502, words.CONFIRMATION_SEND_FAILED);
    case 'email_confirmation.already_confirmed':
      return new Refusal(409, words.CONFIRMATION_ALREADY);
    case 'store.not_found':
      return new Refusal(404, words.PROJECT_NOT_FOUND);
    case 'store.name_invalid':
      return nameRefusal(typed);
    case 'store.owner_only':
      return new Refusal(403, words.OWNER_ONLY);
    case 'store.transition_invalid':
      return new Refusal(409, words.STATE_CHANGED);
    case 'store.subdomain_taken':
    case 'store.subdomain_held':
    case 'store.subdomain_reserved':
    case 'store.subdomain_unavailable':
      return new Refusal(400, words.SLUG_TAKEN);
    case 'store.subdomain_length':
      return slugLengthRefusal(typed);
    case 'store.subdomain_characters':
      return new Refusal(400, words.SLUG_CHARSET);
    case 'store.subdomain_edge_hyphen':
      return new Refusal(400, words.SLUG_HYPHEN_EDGE);
    case 'store.subdomain_double_hyphen':
      return new Refusal(400, words.SLUG_HYPHEN_POSITION);
    default:
      return undefined;
  }
}

/** Runs `work`; an error with a sentence becomes a Refusal, anything else goes on as it is. */
export async function through<T>(door: Door, work: () => Promise<T>, typed: Typed = {}): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw refusalOf(error, door, typed) ?? error;
  }
}
