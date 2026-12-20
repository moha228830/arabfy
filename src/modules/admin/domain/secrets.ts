// Tokens and recovery codes of the admin host. Random values are kept as their SHA-256 only
// (a session token has 256 bits, so no dictionary exists to run against the hash).
import { createHash, timingSafeEqual } from 'node:crypto';

export type RandomBytes = (size: number) => Uint8Array;

export function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function newToken(random: RandomBytes): string {
  return Buffer.from(random(32)).toString('base64url');
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/** The CSRF token of a session is derived from the stored hash, so the server keeps nothing more and the page can read it. */
export function csrfOf(tokenHash: string): string {
  return createHash('sha256').update(`csrf:${tokenHash}`).digest('base64url');
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** A recovery code: three groups of four, as the merchant page prints its own. */
export function newRecoveryCode(random: RandomBytes): string {
  const bytes = random(12);
  const chars = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/** Case, dashes and spaces do not matter when a code is typed back. */
export function normalizeRecoveryCode(typed: string): string | undefined {
  const code = typed.replaceAll(/[\s-]/gu, '').toUpperCase();
  return /^[A-Z0-9]{12}$/u.test(code) ? code : undefined;
}

/** The salt is the account, so one code's hash is no use against another account's sheet. */
export function recoveryHash(accountId: string, code: string): string {
  return hashSecret(`recovery:${accountId}:${code}`);
}

export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
