// An API key's token (spec 18.12): `arf_<16 hex>_<43 base64url>`. The first part is a random public id, listed in the panel
// and found by secret scanners; the second is 256 random bits. The database keeps sha256 of the whole token and the public
// id, never the token: a secret with 256 bits of entropy cannot be guessed, so a fast hash is enough and a password hash
// (made slow to protect weak secrets) would only slow every request.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export interface NewToken {
  readonly token: string;
  readonly publicId: string;
  readonly hash: Buffer;
}

const TOKEN = /^arf_([0-9a-f]{16})_[A-Za-z0-9_-]{43}$/u;

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function newToken(): NewToken {
  const publicId = randomBytes(8).toString('hex');
  const token = `arf_${publicId}_${randomBytes(32).toString('base64url')}`;
  return { token, publicId, hash: hashToken(token) };
}

/** The public id of a well-formed token, else undefined. */
export function publicIdOf(token: string): string | undefined {
  return TOKEN.exec(token)?.[1];
}

/** Constant time: the answer takes as long whatever byte differs. */
export function matchesHash(token: string, stored: Buffer): boolean {
  const given = hashToken(token);
  return given.length === stored.length && timingSafeEqual(given, stored);
}
