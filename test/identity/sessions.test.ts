// IDN-3: changing the password or recovering the account revokes the other
// sessions. Also the session rules of spec section 8: a 256-bit token, only its
// hash stored, 30 days idle, logout revokes exactly that session.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DAY,
  GOOD_PASSWORD,
  OTHER_PASSWORD,
  createHarness,
  count,
  dumpIdentityRows,
  freshIp,
  openSignups,
  refusal,
  registerAccount,
  sha256Hex,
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

describe('IDN-3: password change and recovery revoke sessions', () => {
  it('changing the password revokes every other session and keeps the current one', async () => {
    const a = await registerAccount(h);
    const second = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    const third = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });

    await h.identity.changePassword(a.principal, {
      sessionToken: second.sessionToken,
      currentPassword: a.password,
      newPassword: OTHER_PASSWORD,
      ip: freshIp(),
    });

    expect(await h.identity.authenticator.authenticate(second.sessionToken)).toEqual(a.principal);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
    expect(await h.identity.authenticator.authenticate(third.sessionToken)).toBeUndefined();
  });

  it('the old password stops working and the new one works after a change', async () => {
    const a = await registerAccount(h);
    await h.identity.changePassword(a.principal, {
      sessionToken: a.sessionToken,
      currentPassword: a.password,
      newPassword: OTHER_PASSWORD,
      ip: freshIp(),
    });
    expect((await refusal(h.identity.login({ email: a.email, password: a.password, ip: freshIp() }))).kind).toBe(
      'unauthenticated',
    );
    const again = await h.identity.login({ email: a.email, password: OTHER_PASSWORD, ip: freshIp() });
    expect(again.accountId).toBe(a.accountId);
  });

  it('a change with the wrong current password changes nothing and revokes nothing', async () => {
    const a = await registerAccount(h);
    const other = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    const error = await refusal(
      h.identity.changePassword(a.principal, {
        sessionToken: a.sessionToken,
        currentPassword: 'not the password',
        newPassword: OTHER_PASSWORD,
        ip: freshIp(),
      }),
    );
    expect(error.code).toBe('auth.refused');
    expect(await h.identity.authenticator.authenticate(other.sessionToken)).toEqual(a.principal);
    expect((await h.identity.login({ email: a.email, password: a.password, ip: freshIp() })).accountId).toBe(
      a.accountId,
    );
  });

  it('a weak new password is refused before anything changes', async () => {
    const a = await registerAccount(h);
    const error = await refusal(
      h.identity.changePassword(a.principal, {
        sessionToken: a.sessionToken,
        currentPassword: a.password,
        newPassword: 'short',
        ip: freshIp(),
      }),
    );
    expect(error.code).toBe('password.too_short');
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
  });

  it('a session token of another account cannot be used to change this password', async () => {
    const a = await registerAccount(h);
    const b = await registerAccount(h);
    const error = await refusal(
      h.identity.changePassword(a.principal, {
        sessionToken: b.sessionToken,
        currentPassword: a.password,
        newPassword: OTHER_PASSWORD,
        ip: freshIp(),
      }),
    );
    expect(error.kind).toBe('unauthenticated');
    expect(await h.identity.authenticator.authenticate(b.sessionToken)).toEqual(b.principal);
  });

  it('recovering revokes ALL sessions and issues a fresh one', async () => {
    const a = await registerAccount(h);
    const other = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    const code = a.recoveryCodes[0];
    if (code === undefined) throw new Error('no code');

    const recovered = await h.identity.recover({
      email: a.email,
      code,
      newPassword: OTHER_PASSWORD,
      ip: freshIp(),
    });

    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
    expect(await h.identity.authenticator.authenticate(other.sessionToken)).toBeUndefined();
    expect(await h.identity.authenticator.authenticate(recovered.sessionToken)).toEqual(a.principal);
  });
});

describe('sessions', () => {
  it('a session token is 256 random bits and only its SHA-256 is stored', async () => {
    const a = await registerAccount(h);
    expect(a.sessionToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a.sessionToken, 'base64url')).toHaveLength(32);
    const stored = await h.td.admin.query<{ token_hash: string }>('SELECT token_hash FROM sessions WHERE account_id = $1', [
      a.accountId,
    ]);
    expect(stored.rows.map((r) => r.token_hash)).toEqual([sha256Hex(a.sessionToken)]);
    expect(await dumpIdentityRows(h)).not.toContain(a.sessionToken);
  });

  it('two logins give two different tokens', async () => {
    const a = await registerAccount(h);
    const b = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    expect(b.sessionToken).not.toBe(a.sessionToken);
  });

  it('a session lasts 30 days idle and each use moves that forward', async () => {
    const a = await registerAccount(h);
    h.clock.advance(20 * DAY);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
    h.clock.advance(25 * DAY); // 45 days after sign-in, 25 after the last use
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
    h.clock.advance(31 * DAY);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
  });

  it('an idle session expires just after 30 days and not before', async () => {
    const a = await registerAccount(h);
    h.clock.advance(30 * DAY - 1000);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toEqual(a.principal);
    h.clock.advance(30 * DAY + 1000);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
  });

  it('logout revokes that session only', async () => {
    const a = await registerAccount(h);
    const other = await h.identity.login({ email: a.email, password: a.password, ip: freshIp() });
    await h.identity.logout(a.sessionToken);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
    expect(await h.identity.authenticator.authenticate(other.sessionToken)).toEqual(a.principal);
  });

  it('logout never fails: twice, with an unknown token, with garbage', async () => {
    const a = await registerAccount(h);
    await h.identity.logout(a.sessionToken);
    await h.identity.logout(a.sessionToken);
    await h.identity.logout('x'.repeat(43));
    await h.identity.logout('');
    await h.identity.logout('not a token at all \u0000');
  });

  it('a revoked session is revoked for good', async () => {
    const a = await registerAccount(h);
    await h.identity.logout(a.sessionToken);
    expect(await count(h, 'sessions', `account_id = '${a.accountId}' AND revoked_at IS NOT NULL`)).toBe(1);
    expect(await h.identity.authenticator.authenticate(a.sessionToken)).toBeUndefined();
  });

  it('me tells the page who it is', async () => {
    const a = await registerAccount(h);
    expect(await h.identity.me(a.principal)).toEqual({
      accountId: a.accountId,
      email: a.email,
      emailConfirmed: false,
      isPlatformAdmin: false,
      createdAt: expect.any(Date),
    });
  });

  it('me without a principal is unauthenticated', async () => {
    const error = await refusal(h.identity.me(undefined));
    expect(error.kind).toBe('unauthenticated');
  });

  it('a wrong-password failure shows nothing secret in the error', async () => {
    const a = await registerAccount(h);
    const error = await refusal(h.identity.login({ email: a.email, password: 'wrong horse battery', ip: freshIp() }));
    const shown = JSON.stringify({ m: error.message, c: error.code, d: error.details });
    expect(shown).not.toContain('wrong horse battery');
    expect(shown).not.toContain(GOOD_PASSWORD);
  });
});
