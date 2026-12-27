// Shared set-up for the identity tests: a database, a fixed clock, a fake mail
// sender, the identity use cases wired to Postgres with a cheap argon2id, and
// helpers to look at the raw rows. Every time the code under test sees comes
// from the fixed clock, so a test moves time by calling advance().
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { parseKeyring } from '../../src/kernel/secrets/index.ts';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { isAppError, type AppError } from '../../src/kernel/errors.ts';
import type { Principal } from '../../src/kernel/actor.ts';
import type { Identity, MailSender } from '../../src/modules/identity/index.ts';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { createPostgresIdentity } from '../../src/modules/identity/infra/create-identity.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

export const START = new Date('2030-01-01T00:00:00.000Z');
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const GOOD_PASSWORD = 'correct horse battery';
export const OTHER_PASSWORD = 'another long secret';

export const IDENTITY_TABLES = [
  'accounts',
  'sessions',
  'recovery_codes',
  'email_confirmations',
  'signup_allowlist',
  'identity_settings',
  'stream_tickets',
  'auth_attempts',
] as const;

export interface SentMail {
  readonly to: string;
  readonly code: string;
}

export interface FakeMail extends MailSender {
  readonly sent: SentMail[];
  failNext(): void;
}

export function createFakeMail(): FakeMail {
  const sent: SentMail[] = [];
  let failing = false;
  return {
    sent,
    failNext() {
      failing = true;
    },
    sendConfirmationCode(message) {
      if (failing) {
        failing = false;
        return Promise.reject(new Error('mail is down'));
      }
      sent.push({ to: message.to, code: message.code });
      return Promise.resolve();
    },
  };
}

export interface Harness {
  readonly td: TestDatabase;
  readonly clock: FixedClock;
  readonly mail: FakeMail;
  readonly identity: Identity;
}

/** A keyring made up for this run: the second step's secrets are sealed with it (spec 18.13). */
export const TEST_KEYRING = parseKeyring(`k1:${randomBytes(32).toString('base64')}`, 'k1');

export async function createHarness(): Promise<Harness> {
  const td = await createTestDatabase({ poolMax: 10 });
  const clock = createFixedClock(START);
  const mail = createFakeMail();
  const identity = createPostgresIdentity({
    db: td.db,
    mail,
    clock,
    secrets: TEST_KEYRING,
    // Cheap enough for hundreds of hashes in a test run; the real defaults are tested on their own.
    hasher: createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }),
  });
  return { td, clock, mail, identity };
}

let counter = 0;

export function freshEmail(prefix = 'merchant'): string {
  counter += 1;
  return `${prefix}${counter}-${randomUUID().slice(0, 8)}@example.com`;
}

let ipCounter = 0;

/** An address no other call has used, so the per-address counters of one test never meet another's. */
export function freshIp(): string {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
}

/** A well-formed recovery code (3 groups of 4, as nobel's page prints them) that no account holds. */
export function wrongCode(index: number): string {
  const first = `W${String(index).padStart(3, '2')}`;
  return [first, ...Array.from({ length: 2 }, () => 'ABCD')].join('-');
}

/** Opens sign-up to everyone: the use cases under test are not the allow-list. */
export async function openSignups(h: Harness): Promise<void> {
  await h.td.admin.query("UPDATE identity_settings SET value = 'open' WHERE key = 'signup_mode'");
}

export interface Registered {
  readonly email: string;
  readonly password: string;
  readonly accountId: string;
  readonly sessionToken: string;
  readonly recoveryCodes: readonly string[];
  readonly principal: Principal;
}

export async function registerAccount(
  h: Harness,
  options: { email?: string; password?: string; ip?: string } = {},
): Promise<Registered> {
  const email = options.email ?? freshEmail();
  const password = options.password ?? GOOD_PASSWORD;
  const result = await h.identity.register({ email, password, ip: options.ip ?? freshIp() });
  return {
    email: result.email,
    password,
    accountId: result.accountId,
    sessionToken: result.sessionToken,
    recoveryCodes: result.recoveryCodes,
    principal: { kind: 'account', id: result.accountId },
  };
}

/** A platform admin exists only because an operator made it on the server. */
export async function makeAdmin(h: Harness, accountId: string): Promise<Principal> {
  await h.td.admin.query('UPDATE accounts SET is_platform_admin = true WHERE id = $1', [accountId]);
  return { kind: 'platform_admin', id: accountId };
}

export async function count(h: Harness, table: (typeof IDENTITY_TABLES)[number], where = 'true'): Promise<number> {
  const r = await h.td.admin.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} WHERE ${where}`);
  return Number(r.rows[0]?.n ?? 0);
}

/** Every stored row of every identity table as text: what a database leak would show. */
export async function dumpIdentityRows(h: Harness): Promise<string> {
  const parts: string[] = [];
  for (const table of IDENTITY_TABLES) {
    const r = await h.td.admin.query<{ row: string }>(`SELECT to_jsonb(t)::text AS row FROM ${table} t`);
    parts.push(...r.rows.map((x) => x.row));
  }
  return parts.join('\n');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Runs `work` and returns the AppError it throws; fails the test when it does not throw one. */
export async function refusal(work: Promise<unknown>): Promise<AppError> {
  try {
    await work;
  } catch (error) {
    if (isAppError(error)) return error;
    throw error;
  }
  throw new Error('expected the call to be refused, but it succeeded');
}

/** 'ok' when the call succeeds, otherwise the code of the refusal: for races where only the count of outcomes matters. */
export async function outcomeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return isAppError(error) ? error.code : 'unexpected';
  }
}

/** Everything an error shows a caller or a log: message, code and details. */
export function visibleText(error: AppError): string {
  return JSON.stringify({ message: error.message, code: error.code, details: error.details, name: error.name });
}
