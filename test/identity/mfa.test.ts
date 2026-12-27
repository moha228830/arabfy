// Two-step sign-in of an account (spec 18.13, MFA-1 to MFA-3) on real Postgres: the authenticator code is computed here
// the way the app would, from the secret shown at enrolment.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../../src/kernel/totp.ts';
import { createHarness, freshIp, GOOD_PASSWORD, openSignups, registerAccount, SECOND, MINUTE, wrongCode, type Harness, type Registered } from './kit.ts';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
});

afterAll(async () => {
  await h.td.drop();
});

/** The next 30-second window: every accepted code needs one of its own. */
const nextStep = (): void => h.clock.advance(30 * SECOND);

async function enrol(who: Registered): Promise<{ secret: string; recoveryCodes: readonly string[] }> {
  const { secret } = await h.identity.startMfa(who.principal, { password: GOOD_PASSWORD, ip: freshIp() });
  nextStep();
  const { recoveryCodes } = await h.identity.confirmMfa(who.principal, { code: totpCode(secret, h.clock.now()), ip: freshIp() });
  return { secret, recoveryCodes };
}

const login = (who: Registered, mfaCode?: string, ip = freshIp()) => h.identity.login({ email: who.email, password: who.password, ip, ...(mfaCode === undefined ? {} : { mfaCode }) });

describe('turning it on', () => {
  it('asks for the password, then a first code, and shows ten recovery codes once, keeping only their fingerprints', async () => {
    const who = await registerAccount(h);
    await expect(h.identity.startMfa(who.principal, { password: 'wrong wrong wrong', ip: freshIp() })).rejects.toMatchObject({ code: 'auth.refused' });
    const enrolment = await h.identity.startMfa(who.principal, { password: GOOD_PASSWORD, ip: freshIp() });
    expect(enrolment.secret).toMatch(/^[A-Z2-7]{32}$/u);
    expect(enrolment.otpauthUri).toContain(`secret=${enrolment.secret}`);
    // Not on until a code proves the app holds the secret: sign-in asks for nothing yet.
    await expect(login(who)).resolves.toBeDefined();
    await expect(h.identity.confirmMfa(who.principal, { code: '000000', ip: freshIp() })).rejects.toMatchObject({ code: 'mfa.code_wrong' });
    nextStep();
    const { recoveryCodes } = await h.identity.confirmMfa(who.principal, { code: totpCode(enrolment.secret, h.clock.now()), ip: freshIp() });
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    const stored = await h.td.admin.query('SELECT code_hash FROM account_mfa_recovery_codes WHERE account_id = $1', [who.accountId]);
    expect(stored.rows).toHaveLength(10);
    const everything = JSON.stringify([stored.rows, (await h.td.admin.query('SELECT * FROM account_mfa WHERE account_id = $1', [who.accountId])).rows]);
    for (const code of recoveryCodes) expect(everything).not.toContain(code.replaceAll('-', ''));
    // Sealed: the row has an envelope and the secret is nowhere in it; nothing returns it after enrolment.
    expect(everything).not.toContain(enrolment.secret);
    expect(await h.identity.mfaStatus(who.principal)).toEqual({ enabled: true, recoveryCodesLeft: 10 });
    expect(await h.identity.mfaEnabledAmong([who.accountId])).toEqual(new Set([who.accountId]));
    await expect(h.identity.startMfa(who.principal, { password: GOOD_PASSWORD, ip: freshIp() })).rejects.toMatchObject({ code: 'mfa.already_on' });
  });
});

describe('signing in', () => {
  it('asks for the code after the password, and takes each code once', async () => {
    const who = await registerAccount(h);
    const { secret } = await enrol(who);
    await expect(login(who)).rejects.toMatchObject({ code: 'auth.mfa_required' });
    await expect(h.identity.login({ email: who.email, password: 'wrong wrong wrong', ip: freshIp() })).rejects.toMatchObject({ code: 'auth.refused' });
    nextStep();
    const code = totpCode(secret, h.clock.now());
    await expect(login(who, code)).resolves.toBeDefined();
    await expect(login(who, code)).rejects.toMatchObject({ code: 'auth.mfa_invalid' });
  });

  it('counts a wrong code against the attempt limit, which then refuses even the right one', async () => {
    const who = await registerAccount(h);
    const { secret } = await enrol(who);
    const ip = freshIp();
    for (let i = 0; i < 5; i += 1) await expect(login(who, '000000', ip)).rejects.toMatchObject({ code: 'auth.mfa_invalid' });
    nextStep();
    await expect(login(who, totpCode(secret, h.clock.now()), ip)).rejects.toMatchObject({ code: 'auth.rate_limited' });
    h.clock.advance(20 * MINUTE);
    await expect(login(who, totpCode(secret, h.clock.now()), ip)).resolves.toBeDefined();
  });

  it('takes a recovery code once, and the password recovery needs the second step too', async () => {
    const who = await registerAccount(h);
    const { secret, recoveryCodes } = await enrol(who);
    const [first = '', second = ''] = recoveryCodes;
    await expect(login(who, first.toLowerCase())).resolves.toBeDefined();
    await expect(login(who, first)).rejects.toMatchObject({ code: 'auth.mfa_invalid' });
    expect((await h.identity.mfaStatus(who.principal)).recoveryCodesLeft).toBe(9);
    await expect(login(who, wrongCode(1))).rejects.toMatchObject({ code: 'auth.mfa_invalid' });

    const sheet = who.recoveryCodes[0] ?? '';
    const reset = { email: who.email, code: sheet, newPassword: 'a whole new passphrase', ip: freshIp() };
    await expect(h.identity.recover(reset)).rejects.toMatchObject({ code: 'auth.mfa_required' });
    await expect(h.identity.recover({ ...reset, mfaCode: '000000' })).rejects.toMatchObject({ code: 'auth.mfa_invalid' });
    nextStep();
    // The refusals spent nothing of the password's sheet.
    await expect(h.identity.recover({ ...reset, mfaCode: totpCode(secret, h.clock.now()) })).resolves.toBeDefined();
    await expect(login({ ...who, password: reset.newPassword }, second)).resolves.toBeDefined();
  });
});

describe('turning it off', () => {
  it('asks for the password and a code, and leaves open sessions open', async () => {
    const who = await registerAccount(h);
    const { secret } = await enrol(who);
    await expect(h.identity.disableMfa(who.principal, { password: 'wrong wrong wrong', code: '123456', ip: freshIp() })).rejects.toMatchObject({ code: 'auth.refused' });
    await expect(h.identity.disableMfa(who.principal, { password: GOOD_PASSWORD, code: '000000', ip: freshIp() })).rejects.toMatchObject({ code: 'mfa.code_wrong' });
    nextStep();
    await h.identity.disableMfa(who.principal, { password: GOOD_PASSWORD, code: totpCode(secret, h.clock.now()), ip: freshIp() });
    expect(await h.identity.mfaStatus(who.principal)).toEqual({ enabled: false, recoveryCodesLeft: 0 });
    await expect(login(who)).resolves.toBeDefined();
    const sessions = await h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM sessions WHERE account_id = $1 AND revoked_at IS NULL', [who.accountId]);
    // The one of the sign-up, and the sign-ins above.
    expect(Number(sessions.rows[0]?.n)).toBeGreaterThanOrEqual(2);
    await expect(h.identity.disableMfa(who.principal, { password: GOOD_PASSWORD, code: '000000', ip: freshIp() })).rejects.toMatchObject({ code: 'mfa.not_on' });
  });
});
