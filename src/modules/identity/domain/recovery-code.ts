// Recovery codes (spec section 8): five per account, shown once, written as
// nobel's page writes them (the page is copied unchanged): three groups of four
// characters, `XXXX-XXXX-XXXX`, from a thirty-symbol alphabet with no I, L, O,
// U, 0 or 1, so none can be misread for another symbol. Twelve characters are
// 58.9 bits. The dashes are cosmetic and stripped, with spaces and case, before
// anything is hashed; the length check runs on that normalised form.
//
// Each character is drawn with node's `randomInt`, which is uniform (rejection
// sampling). The obvious `randomBytes(1)[0] % 30` is biased, because 256 is not
// a multiple of 30. The bias has no honest statistical test, so the guard is a
// test that `randomInt` is what is called, over exactly the alphabet.
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

export const RECOVERY_CODE_COUNT = 5;
const GROUPS = 3;
const GROUP_LENGTH = 4;
export const RECOVERY_CODE_LENGTH = GROUPS * GROUP_LENGTH;
export const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';

/** One spelling per code, so a dash, a space or a lower-case letter is not a wrong code. */
export function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replaceAll(/[^A-Z0-9]/g, '');
}


function randomGroup(): string {
  let out = '';
  for (let i = 0; i < GROUP_LENGTH; i += 1) out += RECOVERY_ALPHABET.charAt(randomInt(RECOVERY_ALPHABET.length));
  return out;
}

export function newRecoveryCode(): string {
  return Array.from({ length: GROUPS }, randomGroup).join('-');
}

export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
}

// Stored form: `scrypt$N$r$p$salt$key` (hex), the form nobel's panel writes its
// password hashes in, with a fresh 16-byte salt per code. A code has 59 bits,
// not 256, so unlike a session token it is NOT stored as a bare SHA-256: a
// leaked database would be brute-forced in hours. scrypt with a salt makes each
// guess cost memory and time and never repeats between codes or accounts.
const COST = 16_384;
const BLOCK_SIZE = 8;
const PARALLELIZATION = 1;
const KEY_BYTES = 64;
const SALT_BYTES = 16;
const STORED_PATTERN = /^scrypt\$([1-9][0-9]{0,8})\$([1-9][0-9]{0,2})\$([1-9][0-9]{0,2})\$([0-9a-f]{2,128})\$([0-9a-f]{2,256})$/;

// The costs a stored value may name: ours and anything older, never a value
// that would ask the server for gigabytes.
const MAX_COST = 1 << 20;
const MAX_BLOCK_SIZE = 32;
const MAX_PARALLELIZATION = 16;
function derive(code: string, salt: Buffer, keyBytes: number, cost: number, blockSize: number, parallelization: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      normalizeRecoveryCode(code),
      salt,
      keyBytes,
      { cost, blockSize, parallelization, maxmem: 256 * cost * blockSize },
      (error, key) => {
        if (error === null) resolve(key);
        else reject(error);
      },
    );
  });
}

/** A new stored value for a code, with its own salt. Two calls on one code never agree. */
export async function hashRecoveryCode(code: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(code, salt, KEY_BYTES, COST, BLOCK_SIZE, PARALLELIZATION);
  return ['scrypt', COST, BLOCK_SIZE, PARALLELIZATION, salt.toString('hex'), key.toString('hex')].join('$');
}

// What a stored value that cannot be read is checked against, so the work done
// does not tell a missing or unreadable value from a wrong code.
const DECOY_SALT = randomBytes(SALT_BYTES);

/**
 * Whether `code` is the one `stored` was made from, in constant time. A stored
 * value in any other form is a wrong code (after the same derivation), never an
 * exception. The parameters come from the stored value, so a value written under
 * older costs stays readable after the costs change.
 */
export async function verifyRecoveryCode(code: string, stored: string | undefined): Promise<boolean> {
  const match = stored === undefined ? null : STORED_PATTERN.exec(stored);
  const [, cost, blockSize, parallelization, salt, key] = match ?? [];
  const expected = Buffer.from(key ?? '', 'hex');
  const readable =
    match !== null &&
    expected.length > 0 &&
    Number(cost) <= MAX_COST &&
    Number(blockSize) <= MAX_BLOCK_SIZE &&
    Number(parallelization) <= MAX_PARALLELIZATION;
  const actual = await derive(
    code,
    readable ? Buffer.from(salt ?? '', 'hex') : DECOY_SALT,
    readable ? expected.length : KEY_BYTES,
    readable ? Number(cost) : COST,
    readable ? Number(blockSize) : BLOCK_SIZE,
    readable ? Number(parallelization) : PARALLELIZATION,
  ).catch(() => undefined);
  if (actual === undefined || !readable || actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}
