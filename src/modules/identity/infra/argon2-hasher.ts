// Passwords with argon2id from Node's own crypto (spec section 8): no package.
// Stored as a PHC string, `$argon2id$v=19$m=…,t=…,p=…$salt$hash`, so the
// parameters travel with each hash and can be raised later without breaking
// the ones already stored.
import { argon2, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { PasswordHasher } from '../application/ports.ts';

export interface Argon2Settings {
  /** Memory in KiB. */
  readonly memoryKiB: number;
  readonly passes: number;
  readonly parallelism: number;
}

/** The OWASP minimum for argon2id: 19 MiB, 2 passes, 1 lane. */
export const DEFAULT_ARGON2: Argon2Settings = { memoryKiB: 19_456, passes: 2, parallelism: 1 };

const SALT_BYTES = 16;
const TAG_BYTES = 32;
// What a stored hash may ask of us when verifying. A hash is our own data, but a bad row must not
// become a way to make the server allocate gigabytes.
const MAX_MEMORY_KIB = 262_144;
const MAX_PASSES = 10;
const MAX_PARALLELISM = 16;

const PHC = /^\$argon2id\$v=19\$m=(\d{1,9}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{6,})$/;

function derive(password: string, salt: Buffer, settings: Argon2Settings, tagLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism: settings.parallelism,
        tagLength,
        memory: settings.memoryKiB,
        passes: settings.passes,
      },
      (error, key) => (error === null ? resolve(key) : reject(error)),
    );
  });
}

function unpadded(bytes: Buffer): string {
  return bytes.toString('base64').replaceAll('=', '');
}

interface Parsed {
  readonly settings: Argon2Settings;
  readonly salt: Buffer;
  readonly tag: Buffer;
}

function parse(stored: string): Parsed | undefined {
  const m = PHC.exec(stored);
  if (m === null) return undefined;
  const settings: Argon2Settings = { memoryKiB: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]) };
  const salt = Buffer.from(m[4] ?? '', 'base64');
  const tag = Buffer.from(m[5] ?? '', 'base64');
  const sane =
    settings.parallelism >= 1 &&
    settings.parallelism <= MAX_PARALLELISM &&
    settings.passes >= 2 &&
    settings.passes <= MAX_PASSES &&
    settings.memoryKiB > 8 * settings.parallelism &&
    settings.memoryKiB <= MAX_MEMORY_KIB &&
    salt.length >= 8 &&
    tag.length >= 4 &&
    tag.length <= 64;
  return sane ? { settings, salt, tag } : undefined;
}

async function check(password: string, parsed: Parsed): Promise<boolean> {
  const tag = await derive(password, parsed.salt, parsed.settings, parsed.tag.length);
  return tag.length === parsed.tag.length && timingSafeEqual(tag, parsed.tag);
}

export function createArgon2Hasher(settings: Argon2Settings = DEFAULT_ARGON2): PasswordHasher {
  async function hash(password: string): Promise<string> {
    const salt = randomBytes(SALT_BYTES);
    const tag = await derive(password, salt, settings, TAG_BYTES);
    const { memoryKiB: m, passes: t, parallelism: p } = settings;
    return `$argon2id$v=19$m=${m},t=${t},p=${p}$${unpadded(salt)}$${unpadded(tag)}`;
  }

  // A real hash of this hasher's own cost, to spend the same work on when there is nothing to compare with.
  let decoy: Promise<Parsed> | undefined;
  function decoyHash(): Promise<Parsed> {
    decoy ??= hash(randomUUID()).then((stored) => {
      const parsed = parse(stored);
      if (parsed === undefined) throw new Error('the hasher wrote a hash it cannot read');
      return parsed;
    });
    return decoy;
  }

  return {
    hash,
    async verify(password, stored) {
      const parsed = stored === undefined ? undefined : parse(stored);
      if (parsed === undefined) {
        // No account, or a row we cannot read: the work of one check is spent anyway, and the answer is no.
        await check(password, await decoyHash());
        return false;
      }
      return check(password, parsed);
    },
  };
}
