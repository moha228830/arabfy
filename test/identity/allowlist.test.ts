// IDN-6: in list mode an address outside the list cannot register and one
// inside can; only a platform admin edits the list and the mode.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import {
  GOOD_PASSWORD,
  count,
  createHarness,
  freshEmail,
  freshIp,
  makeAdmin,
  refusal,
  registerAccount,
  openSignups,
  type Harness,
} from './kit.ts';

let h: Harness;
let admin: Principal;

beforeAll(async () => {
  h = await createHarness();
  // The admin is made while sign-ups are open, then the platform goes back to its default.
  await openSignups(h);
  const first = await registerAccount(h);
  admin = await makeAdmin(h, first.accountId);
  await h.td.admin.query("UPDATE identity_settings SET value = 'list' WHERE key = 'signup_mode'");
});

afterAll(async () => {
  await h.td.drop();
});

describe('IDN-6: the closed-beta allow-list', () => {
  it('the platform starts in list mode', async () => {
    const fresh = await createHarness();
    try {
      const r = await fresh.td.admin.query<{ value: string }>("SELECT value FROM identity_settings WHERE key = 'signup_mode'");
      expect(r.rows[0]?.value).toBe('list');
      const error = await refusal(fresh.identity.register({ email: freshEmail('first'), password: GOOD_PASSWORD, ip: freshIp() }));
      expect(error.code).toBe('signup.invite_only');
    } finally {
      await fresh.td.drop();
    }
  });

  it('an address outside the list cannot register, and nothing is created', async () => {
    const accounts = await count(h, 'accounts');
    const sessions = await count(h, 'sessions');
    const error = await refusal(h.identity.register({ email: freshEmail('outsider'), password: GOOD_PASSWORD, ip: freshIp() }));
    expect(error.kind).toBe('forbidden');
    expect(error.code).toBe('signup.invite_only');
    expect(await count(h, 'accounts')).toBe(accounts);
    expect(await count(h, 'sessions')).toBe(sessions);
  });

  it('an address on the list registers, in any spelling', async () => {
    const email = freshEmail('invited');
    await h.identity.addAllowedEmail(admin, `  ${email.toUpperCase()} `);
    const result = await h.identity.register({ email, password: GOOD_PASSWORD, ip: freshIp() });
    expect(result.email).toBe(email);
    expect(result.recoveryCodes).toHaveLength(5);
  });

  it('removing an address closes the door again but keeps the account it already made', async () => {
    const email = freshEmail('leaver');
    await h.identity.addAllowedEmail(admin, email);
    const joined = await h.identity.register({ email, password: GOOD_PASSWORD, ip: freshIp() });
    await h.identity.removeAllowedEmail(admin, email);
    const other = freshEmail('late');
    await h.identity.addAllowedEmail(admin, other);
    await h.identity.removeAllowedEmail(admin, other);
    expect((await refusal(h.identity.register({ email: other, password: GOOD_PASSWORD, ip: freshIp() }))).code).toBe(
      'signup.invite_only',
    );
    expect((await h.identity.login({ email, password: GOOD_PASSWORD, ip: freshIp() })).accountId).toBe(joined.accountId);
  });

  it('adding twice is harmless, removing what is not there is harmless, and the list reads back sorted', async () => {
    const one = freshEmail('b-list');
    const two = freshEmail('a-list');
    await h.identity.addAllowedEmail(admin, one);
    await h.identity.addAllowedEmail(admin, one);
    await h.identity.addAllowedEmail(admin, two);
    await h.identity.removeAllowedEmail(admin, freshEmail('never-added'));
    const listed = await h.identity.listAllowedEmails(admin);
    expect(listed).toEqual(listed.toSorted());
    expect(listed.filter((e) => e === one)).toHaveLength(1);
    expect(listed).toContain(two);
  });

  it('refuses to add something that is not an address', async () => {
    const error = await refusal(h.identity.addAllowedEmail(admin, 'not an address'));
    expect(error.code).toBe('email.invalid');
  });

  it('open mode lets anyone register, and the list takes over again when set back', async () => {
    await h.identity.setSignupMode(admin, 'open');
    const open = await h.identity.register({ email: freshEmail('walkin'), password: GOOD_PASSWORD, ip: freshIp() });
    expect(open.sessionToken.length).toBeGreaterThan(0);
    await h.identity.setSignupMode(admin, 'list');
    expect(
      (await refusal(h.identity.register({ email: freshEmail('walkin'), password: GOOD_PASSWORD, ip: freshIp() }))).code,
    ).toBe('signup.invite_only');
  });

  it('a refused invite-only registration also counts against the address', async () => {
    const ip = '203.0.113.200';
    for (let i = 0; i < 5; i += 1) {
      await refusal(h.identity.register({ email: freshEmail('probe'), password: GOOD_PASSWORD, ip }));
    }
    expect((await refusal(h.identity.register({ email: freshEmail('probe'), password: GOOD_PASSWORD, ip }))).code).toBe(
      'auth.rate_limited',
    );
  });
});

describe('only a platform admin edits the list', () => {
  it('a plain account is forbidden', async () => {
    const plain = await registerAccountOpen();
    for (const act of [
      () => h.identity.addAllowedEmail(plain, freshEmail()),
      () => h.identity.removeAllowedEmail(plain, freshEmail()),
      () => h.identity.listAllowedEmails(plain),
      () => h.identity.setSignupMode(plain, 'open'),
      () => h.identity.signupMode(plain),
    ]) {
      expect((await refusal(act())).kind).toBe('forbidden');
    }
  });

  it('no principal is unauthenticated', async () => {
    for (const act of [
      () => h.identity.addAllowedEmail(undefined, freshEmail()),
      () => h.identity.listAllowedEmails(undefined),
      () => h.identity.setSignupMode(undefined, 'open'),
    ]) {
      expect((await refusal(act())).kind).toBe('unauthenticated');
    }
  });

  it('a principal that claims to be an admin is checked against the database', async () => {
    const plain = await registerAccountOpen();
    const forged: Principal = { kind: 'platform_admin', id: plain.id };
    expect((await refusal(h.identity.addAllowedEmail(forged, freshEmail()))).kind).toBe('forbidden');
    const ghost: Principal = { kind: 'platform_admin', id: '0192f0a0-0000-7000-8000-0000000000ff' };
    expect((await refusal(h.identity.listAllowedEmails(ghost))).kind).toBe('forbidden');
  });

  it('the application database role cannot make an admin, whatever the code does', async () => {
    const plain = await registerAccountOpen();
    const app = h.td.rawPool('arabfy_app');
    await expect(app.query('UPDATE accounts SET is_platform_admin = true WHERE id = $1', [plain.id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      app.query(
        "INSERT INTO accounts (id, email, password_hash, created_at, is_platform_admin) VALUES (gen_random_uuid(), 'x@y.zz', '$argon2id$x', now(), true)",
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

async function registerAccountOpen(): Promise<Principal> {
  await h.identity.setSignupMode(admin, 'open');
  try {
    const a = await registerAccount(h);
    return a.principal;
  } finally {
    await h.identity.setSignupMode(admin, 'list');
  }
}
