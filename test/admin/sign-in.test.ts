// The admin host's sign-in (spec 8): password, then the second step. The secret is shown once to enrol,
// recovery codes come with the first code, a code works once, every wrong try is counted by the same
// budget as a wrong password, and a demoted admin's session is dead on its next request.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../../src/modules/admin/domain/totp.ts';
import { MINUTE, PASSWORD, SECOND, createAdminRig, freshIp, makeAdminAccount, signInAdmin, type AdminRig } from './kit.ts';

let rig: AdminRig;
const clock = () => rig.stores.clock;

beforeAll(async () => {
  rig = await createAdminRig();
});

afterAll(async () => {
  await rig.stores.td.drop();
});

describe('enrolment', () => {
  it('shows the secret after a right password, keeps it, and confirms it with the first right code', async () => {
    const account = await makeAdminAccount(rig);
    const ip = freshIp();
    const shown = await rig.admin.signIn({ email: account.email, password: PASSWORD, ip });
    expect(shown).toMatchObject({ status: 'mfa_enrol' });
    if (shown.status !== 'mfa_enrol') return;
    expect(shown.secret).toMatch(/^[A-Z2-7]{32}$/u);
    expect(shown.otpauthUri).toContain(`secret=${shown.secret}`);
    // Asked again before a code is typed, the same secret is shown (a page reload does not lose it).
    const again = await rig.admin.signIn({ email: account.email, password: PASSWORD, ip });
    expect(again).toMatchObject({ status: 'mfa_enrol', secret: shown.secret });
    // No session exists yet.
    expect((await rig.stores.td.admin.query('SELECT count(*)::int AS n FROM admin_sessions WHERE account_id = $1', [account.accountId])).rows).toEqual([{ n: 0 }]);

    const done = await rig.admin.signIn({ email: account.email, password: PASSWORD, ip, code: totpCode(shown.secret, clock().now()) });
    expect(done.status).toBe('ok');
    if (done.status !== 'ok') return;
    expect(done.recoveryCodes).toHaveLength(8);
    expect(done.recoveryCodes?.every((c) => /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/u.test(c))).toBe(true);
    // Now the account has a second step: a password alone asks for the code.
    clock().advance(60 * SECOND);
    expect(await rig.admin.signIn({ email: account.email, password: PASSWORD, ip })).toEqual({ status: 'mfa_required' });
  });

  it('a wrong first code enrols nothing and counts as a failure', async () => {
    const account = await makeAdminAccount(rig);
    const ip = freshIp();
    await rig.admin.signIn({ email: account.email, password: PASSWORD, ip });
    await expect(rig.admin.signIn({ email: account.email, password: PASSWORD, ip, code: '000000' })).rejects.toMatchObject({ code: 'auth.refused' });
    const row = await rig.stores.td.admin.query('SELECT confirmed_at FROM admin_mfa WHERE account_id = $1', [account.accountId]);
    expect(row.rows).toEqual([{ confirmed_at: null }]);
  });

  it('keeps only hashes: no secret code and no session token is readable from the tables', async () => {
    const signed = await signInAdmin(rig);
    const text = JSON.stringify((await rig.stores.td.admin.query('SELECT * FROM admin_recovery_codes WHERE account_id = $1', [signed.account.accountId])).rows) +
      JSON.stringify((await rig.stores.td.admin.query('SELECT * FROM admin_sessions WHERE account_id = $1', [signed.account.accountId])).rows);
    expect(text).not.toContain(signed.sessionToken);
    for (const recovery of signed.recoveryCodes) expect(text).not.toContain(recovery.replaceAll('-', ''));
    // The platform role reads no secret at all.
    await expect(rig.stores.td.rawPool('arabfy_platform').query('SELECT secret FROM admin_mfa')).rejects.toMatchObject({ code: '42501' });
  });
});

describe('every sign-in after that', () => {
  it('needs the password and a code; a code works once; the next step works', async () => {
    const signed = await signInAdmin(rig);
    const ip = freshIp();
    clock().advance(60 * SECOND);
    const code = totpCode(signed.secret, clock().now());
    expect((await rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code })).status).toBe('ok');
    await expect(rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code })).rejects.toMatchObject({ code: 'auth.refused' });
    clock().advance(30 * SECOND);
    expect((await rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code: totpCode(signed.secret, clock().now()) })).status).toBe('ok');
  });

  it('a recovery code works instead of the app, once, in any case and with or without dashes', async () => {
    const signed = await signInAdmin(rig);
    const ip = freshIp();
    const [first = '', second = ''] = signed.recoveryCodes;
    expect((await rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, recoveryCode: first.toLowerCase().replaceAll('-', ' ') })).status).toBe('ok');
    await expect(rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, recoveryCode: first })).rejects.toMatchObject({ code: 'auth.refused' });
    expect((await rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, recoveryCode: second })).status).toBe('ok');
  });

  it('a wrong password, an address nobody has and an account that is no admin are refused alike', async () => {
    const signed = await signInAdmin(rig);
    const ip = freshIp();
    const merchant = (await rig.stores.td.admin.query<{ email: string }>("SELECT email FROM accounts WHERE is_platform_admin = false LIMIT 1")).rows[0]?.email ?? 'nobody@example.com';
    const refusals = [
      () => rig.admin.signIn({ email: signed.account.email, password: 'wrong wrong wrong', ip, code: totpCode(signed.secret, clock().now()) }),
      () => rig.admin.signIn({ email: 'nobody@example.com', password: PASSWORD, ip }),
      () => rig.admin.signIn({ email: merchant, password: PASSWORD, ip }),
    ];
    for (const refusal of refusals) await expect(refusal()).rejects.toMatchObject({ kind: 'unauthenticated', code: 'auth.refused' });
  });

  it('five wrong codes block the sixth, even a right one: the code is guarded like the password', async () => {
    const signed = await signInAdmin(rig);
    const ip = freshIp();
    clock().advance(60 * SECOND);
    for (let i = 0; i < 5; i += 1) {
      await expect(rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code: String(100000 + i) })).rejects.toMatchObject({ code: 'auth.refused' });
    }
    await expect(rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code: totpCode(signed.secret, clock().now()) })).rejects.toMatchObject({ code: 'auth.rate_limited' });
    clock().advance(30 * MINUTE);
    expect((await rig.admin.signIn({ email: signed.account.email, password: PASSWORD, ip, code: totpCode(signed.secret, clock().now()) })).status).toBe('ok');
  });
});

describe('the session behind the cookie', () => {
  it('is found by its token, with the CSRF token it was given, and refreshed by use', async () => {
    const signed = await signInAdmin(rig);
    const found = await rig.admin.sessions.find(signed.sessionToken);
    expect(found).toEqual({ principal: signed.account.principal, csrfToken: signed.csrfToken });
    expect(await rig.admin.sessions.find('A'.repeat(43))).toBeUndefined();
    expect(await rig.admin.sessions.find('short')).toBeUndefined();
  });

  it('ends after 4 hours without a request, and sooner by signing out', async () => {
    const signed = await signInAdmin(rig);
    clock().advance(3 * 60 * MINUTE);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeDefined();
    clock().advance(3 * 60 * MINUTE + 59 * MINUTE);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeDefined();
    clock().advance(4 * 60 * MINUTE + SECOND);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeUndefined();
    const other = await signInAdmin(rig);
    await rig.admin.signOut(other.sessionToken);
    expect(await rig.admin.sessions.find(other.sessionToken)).toBeUndefined();
  });

  it('is dead the moment the account is no admin, and stays dead', async () => {
    const signed = await signInAdmin(rig);
    await rig.stores.td.admin.query('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [signed.account.accountId]);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeUndefined();
    await rig.stores.td.admin.query('UPDATE accounts SET is_platform_admin = true WHERE id = $1', [signed.account.accountId]);
    expect(await rig.admin.sessions.find(signed.sessionToken)).toBeUndefined();
  });
});
