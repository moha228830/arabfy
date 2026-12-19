// Every secret this module hands out (session token, stream ticket, recovery
// code) is random and only its SHA-256 is stored. The input is 256 random
// bits, so there is no dictionary to run against the hash and nothing for a
// stretched function to buy (unlike a password, which is hashed with argon2id).
import { createHash, timingSafeEqual } from 'node:crypto';

export type RandomBytes = (size: number) => Uint8Array;

/** 32 random bytes as 43 URL-safe characters: a session token or a stream ticket. */
export function newToken(random: RandomBytes): string {
  return Buffer.from(random(32)).toString('base64url');
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Whether a string can possibly be a token; anything else never reaches the database. */
export function looksLikeToken(value: string): boolean {
  return TOKEN_PATTERN.test(value);
}

export function hashSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Six decimal digits, uniformly (rejection sampling: 2^32 is not a multiple of 10^6). */
export function newSixDigitCode(random: RandomBytes): string {
  const limit = 4_294_000_000; // the largest multiple of 1_000_000 below 2^32
  for (;;) {
    const value = Buffer.from(random(4)).readUInt32BE(0);
    if (value < limit) return String(value % 1_000_000).padStart(6, '0');
  }
}
