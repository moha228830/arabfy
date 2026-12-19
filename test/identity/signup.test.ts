// IDN-5: registering with an address that already has an account is refused,
// creates nothing, and changes nothing about the account that exists.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  GOOD_PASSWORD,
  OTHER_PASSWORD,
  count,
  createHarness,
  dumpIdentityRows,
  freshEmail,
  freshIp,
  openSignups,
  outcomeOf,
  refusal,
  registerAccount,
  visibleText,
  type Harness,
} from './kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

async function snapshot(): Promise<Record<string, number>> {
  return {
    accounts: await count(h, 'accounts'),
    sessions: await count(h, 'sessions'),
    recovery: await count(h, 'recovery_codes'),
  };
}

describe('IDN-5: sign-up with a used address', () => {
  it('is refused, creates nothing and leaves the existing account untouched', async () => {
    const a = await registerAccount(h);
    const before = await snapshot();
    const hashBefore = (await h.td.admin.query<{ password_hash: string }>('SELECT password_hash FROM accounts WHERE id = $1', [a.accountId])).rows[0]
      ?.password_hash;

    const error = await refusal(h.identity.register({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() }));

    expect(error.kind).toBe('unauthenticated');
    expect(error.code).toBe('auth.refused');
    expect(await snapshot()).toEqual(before);
    const hashAfter = (await h.td.admin.query<{ password_hash: string }>('SELECT password_hash FROM accounts WHERE id = $1', [a.accountId])).rows[0]
      ?.password_hash;
    expect(hashAfter).toBe(hashBefore);
    // The old password still opens it and the one the intruder tried does not.
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(a.accountId);
    expect((await refusal(h.identity.login({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() }))).code).toBe(
      'auth.refused',
    );
  });

  it('is refused even with the right password: it never signs in, and mints no sheet', async () => {
    const a = await registerAccount(h);
    const before = await snapshot();
    const error = await refusal(h.identity.register({ email: a.email, password: a.password, ip: freshIp() }));
    expect(error.code).toBe('auth.refused');
    expect(await snapshot()).toEqual(before);
  });

  it('treats another spelling of the same address as the same account', async () => {
    const a = await registerAccount(h, { email: freshEmail('Mixed.Case') });
    const before = await snapshot();
    const error = await refusal(
      h.identity.register({ email: `  ${a.email.toUpperCase()}  `, password: OTHER_PASSWORD, ip: freshIp() }),
    );
    expect(error.code).toBe('auth.refused');
    expect(await snapshot()).toEqual(before);
  });

  it('says the same thing a wrong password says: the refusal tells nothing about the account', async () => {
    const a = await registerAccount(h);
    const taken = await refusal(h.identity.register({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() }));
    const wrong = await refusal(h.identity.login({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() }));
    expect({ kind: taken.kind, code: taken.code, message: taken.message }).toEqual({
      kind: wrong.kind,
      code: wrong.code,
      message: wrong.message,
    });
  });

  it('lets only one of many parallel registrations of one address win', async () => {
    const email = freshEmail('race');
    const outcomes = await Promise.all(
      Array.from({ length: 8 }, () =>
        outcomeOf(h.identity.register({ email, password: GOOD_PASSWORD, ip: freshIp() })),
      ),
    );
    expect(outcomes.filter((o) => o === 'ok')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'auth.refused')).toHaveLength(7);
    expect(await count(h, 'accounts', `email = '${email}'`)).toBe(1);
    expect(await count(h, 'recovery_codes', `account_id = (SELECT id FROM accounts WHERE email = '${email}')`)).toBe(5);
  });

  it('the database itself refuses a second row for an address in another case', async () => {
    const a = await registerAccount(h);
    await expect(
      h.td.admin.query(
        "INSERT INTO accounts (id, email, password_hash, created_at) VALUES (gen_random_uuid(), $1, '$argon2id$x', now())",
        [a.email.toUpperCase()],
      ),
    ).rejects.toThrow();
  });
});

describe('sign-up that works', () => {
  it('creates the account, signs the person in at once and returns five recovery codes', async () => {
    const email = freshEmail();
    const result = await h.identity.register({ email, password: GOOD_PASSWORD, ip: freshIp() });
    expect(result.email).toBe(email);
    expect(await h.identity.authenticator.authenticate(result.sessionToken)).toEqual({
      kind: 'account',
      id: result.accountId,
    });
    expect(result.recoveryCodes).toHaveLength(5);
    expect(new Set(result.recoveryCodes).size).toBe(5);
    for (const code of result.recoveryCodes) expect(code).toMatch(/^([ABCDEFGHJKMNPQRSTVWXYZ2-9]{4}-){2}[ABCDEFGHJKMNPQRSTVWXYZ2-9]{4}$/);
    expect(await count(h, 'recovery_codes', `account_id = '${result.accountId}'`)).toBe(5);
  });

  it('keeps the address in one normal spelling', async () => {
    const raw = freshEmail('Padded');
    const result = await h.identity.register({ email: `  ${raw.toUpperCase()} `, password: GOOD_PASSWORD, ip: freshIp() });
    expect(result.email).toBe(raw.toLowerCase());
    const login = await h.identity.login({ email: raw, password: GOOD_PASSWORD, ip: freshIp() });
    expect(login.accountId).toBe(result.accountId);
  });

  it('stores the password as argon2id, never the password', async () => {
    const a = await registerAccount(h, { password: 'a very unusual passphrase 42' });
    const row = await h.td.admin.query<{ password_hash: string }>('SELECT password_hash FROM accounts WHERE id = $1', [a.accountId]);
    expect(row.rows[0]?.password_hash.startsWith('$argon2id$v=19$')).toBe(true);
    expect(await dumpIdentityRows(h)).not.toContain('a very unusual passphrase 42');
  });

  it('refuses a bad address with nothing created', async () => {
    const before = await snapshot();
    for (const email of ['', 'nobody', 'a@b', 'two words@example.com', 'x@@example.com', `${'a'.repeat(250)}@example.com`]) {
      const error = await refusal(h.identity.register({ email, password: GOOD_PASSWORD, ip: freshIp() }));
      expect(error.kind).toBe('invalid');
      expect(error.code).toBe('email.invalid');
    }
    expect(await snapshot()).toEqual(before);
  });

  it('refuses a weak password with nothing created, and never repeats it back', async () => {
    const before = await snapshot();
    const error = await refusal(h.identity.register({ email: freshEmail(), password: 'weakpw1', ip: freshIp() }));
    expect(error.kind).toBe('invalid');
    expect(error.code).toBe('password.too_short');
    expect(visibleText(error)).not.toContain('weakpw1');
    const common = await refusal(h.identity.register({ email: freshEmail(), password: 'password123', ip: freshIp() }));
    expect(common.code).toBe('password.too_common');
    expect(await snapshot()).toEqual(before);
  });

  it('shows no password, token or code in a refusal', async () => {
    const a = await registerAccount(h);
    const error = await refusal(h.identity.register({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() }));
    const shown = visibleText(error);
    expect(shown).not.toContain(OTHER_PASSWORD);
    expect(shown).not.toContain(a.sessionToken);
    for (const code of a.recoveryCodes) expect(shown).not.toContain(code);
  });
});
