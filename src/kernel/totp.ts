// Time-based one-time passwords (RFC 6238), used by every second step of the platform
// (spec 8 and 18.13): the platform admin's and a merchant account's. HMAC-SHA1, six digits,
// a 30-second step, the secret in base32 so any authenticator app takes it. `acceptStep`
// answers WHICH step a typed code matches, within one step either side of the clock, so
// the caller can refuse a step that was already used (a code works once).
import { createHmac, timingSafeEqual } from 'node:crypto';

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** How many steps either side of now a code is still taken (clock drift of a phone). */
export const TOTP_WINDOW = 1;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 160 bits, as the RFC advises: 32 base32 characters. */
export const SECRET_LENGTH = 32;
export const SECRET_PATTERN = /^[A-Z2-7]{32}$/u;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text) {
    const index = ALPHABET.indexOf(char);
    if (index === -1) throw new Error('not base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

export function newSecret(random: (size: number) => Uint8Array): string {
  return base32Encode(random(20));
}

export function stepOf(at: Date): number {
  return Math.floor(at.getTime() / 1000 / TOTP_STEP_SECONDS);
}

/** The code of one step (RFC 4226 dynamic truncation of the HMAC of the counter). */
export function codeOfStep(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 15;
  const binary = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

export function totpCode(secret: string, at: Date): string {
  return codeOfStep(secret, stepOf(at));
}

/** Spaces a person types between groups are ignored; anything else that is not six digits is no code. */
export function cleanCode(typed: string): string | undefined {
  const code = typed.replaceAll(/[\s-]/gu, '');
  return /^\d{6}$/u.test(code) ? code : undefined;
}

/** The step the code is valid for at `at` (the nearest, within the window), or undefined. */
export function acceptStep(secret: string, typed: string, at: Date): number | undefined {
  const code = cleanCode(typed);
  if (code === undefined) return undefined;
  const now = stepOf(at);
  let accepted: number | undefined;
  // Every step is computed and compared in constant time, so the answer's speed says nothing about which matched.
  for (let step = now - TOTP_WINDOW; step <= now + TOTP_WINDOW; step += 1) {
    const expected = Buffer.from(codeOfStep(secret, step));
    if (timingSafeEqual(expected, Buffer.from(code)) && accepted === undefined) accepted = step;
  }
  return accepted;
}

/** What an authenticator app scans (the otpauth URI of the Key URI format). */
export function otpauthUri(secret: string, account: string, issuer: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}
