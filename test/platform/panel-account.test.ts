// The account routes of the panel under /v1 (PLT-1): me, logout, change
// password, a new recovery sheet, and the e-mail confirmation. Asked over HTTP
// against the real identity module.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GOOD_PASSWORD, MINUTE, OTHER_PASSWORD, count, makeAdmin } from '../identity/kit.ts';
import { createPanel, type Panel } from './panel-kit.ts';

let p: Panel;

beforeAll(async () => {
  p = await createPanel();
});

afterAll(async () => {
  await p.close();
});

describe('GET /v1/account', () => {
  it('says who is signed in, in the shape the panel reads', async () => {
    const a = await p.signUp();
    const r = await p.call(a.sessionToken, 'GET', '/v1/account');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      accountId: a.accountId,
      email: a.email,
      emailConfirmed: false,
      isPlatformAdmin: false,
      createdAt: p.h.clock.now().toISOString(),
    });
  });

  it('is refused without a session, and with a dead one', async () => {
    expect((await p.call(undefined, 'GET', '/v1/account')).status).toBe(401);
    const a = await p.signUp();
    await p.h.identity.logout(a.sessionToken);
    expect((await p.call(a.sessionToken, 'GET', '/v1/account')).status).toBe(401);
  });

  it('serves an account that holds the platform-admin flag as an ordinary account', async () => {
    const a = await p.signUp();
    await makeAdmin(p.h, a.accountId);
    const r = await p.call(a.sessionToken, 'GET', '/v1/account');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ accountId: a.accountId, isPlatformAdmin: true });
  });
});

describe('POST /v1/account/logout', () => {
  it('ends the session that made the call and no other', async () => {
    const a = await p.signUp();
    const second = await p.h.identity.login({ email: a.email, password: a.password, ip: '10.1.1.1' });
    expect((await p.call(a.sessionToken, 'POST', '/v1/account/logout')).status).toBe(204);
    expect((await p.call(a.sessionToken, 'GET', '/v1/account')).status).toBe(401);
    expect((await p.call(second.sessionToken, 'GET', '/v1/account')).status).toBe(200);
  });
});

describe('POST /v1/account/password', () => {
  it('changes the password, keeps this session and ends the others (IDN-3)', async () => {
    const a = await p.signUp();
    const other = await p.h.identity.login({ email: a.email, password: a.password, ip: '10.1.1.2' });
    const r = await p.call(a.sessionToken, 'POST', '/v1/account/password', { currentPassword: a.password, newPassword: OTHER_PASSWORD });
    expect(r.status).toBe(204);
    expect((await p.call(a.sessionToken, 'GET', '/v1/account')).status).toBe(200);
    expect((await p.call(other.sessionToken, 'GET', '/v1/account')).status).toBe(401);
    expect((await p.h.identity.login({ email: a.email, password: OTHER_PASSWORD, ip: '10.1.1.3' })).accountId).toBe(a.accountId);
  });

  it('refuses a wrong current password with the one refusal, and changes nothing', async () => {
    const a = await p.signUp();
    const r = await p.call(a.sessionToken, 'POST', '/v1/account/password', { currentPassword: 'not the password', newPassword: OTHER_PASSWORD });
    expect(r.status).toBe(401);
    expect(r.body).toMatchObject({ code: 'auth.refused' });
    expect((await p.h.identity.login({ email: a.email, password: a.password, ip: '10.1.1.4' })).accountId).toBe(a.accountId);
  });

  it('refuses a weak new password with its reason', async () => {
    const a = await p.signUp();
    const r = await p.call(a.sessionToken, 'POST', '/v1/account/password', { currentPassword: a.password, newPassword: 'short' });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ code: 'password.too_short' });
  });

  it('refuses a body that is not the shape, before the use case sees it', async () => {
    const a = await p.signUp();
    for (const body of [{}, { currentPassword: a.password }, { currentPassword: 1, newPassword: OTHER_PASSWORD }, { currentPassword: a.password, newPassword: OTHER_PASSWORD, extra: true }]) {
      const r = await p.call(a.sessionToken, 'POST', '/v1/account/password', body);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'request.invalid' });
    }
    expect((await p.h.identity.login({ email: a.email, password: a.password, ip: '10.1.1.5' })).accountId).toBe(a.accountId);
  });

  it("limits by the caller's address: failures from one address, across accounts, block the sixth", async () => {
    const address = '203.0.113.77';
    for (let i = 0; i < 5; i += 1) {
      const someone = await p.signUp();
      const r = await p.call(someone.sessionToken, 'POST', '/v1/account/password', { currentPassword: 'wrong wrong wrong', newPassword: OTHER_PASSWORD }, address);
      expect(r.status).toBe(401);
    }
    const last = await p.signUp();
    const blocked = await p.call(last.sessionToken, 'POST', '/v1/account/password', { currentPassword: last.password, newPassword: OTHER_PASSWORD }, address);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: 'auth.rate_limited' });
    // Another address is not touched.
    const fine = await p.call(last.sessionToken, 'POST', '/v1/account/password', { currentPassword: last.password, newPassword: OTHER_PASSWORD }, '203.0.113.78');
    expect(fine.status).toBe(204);
  });
});

describe('POST /v1/account/recovery-codes', () => {
  it('asks for the password, then shows a new sheet of five once and kills the old one', async () => {
    const a = await p.signUp();
    const denied = await p.call(a.sessionToken, 'POST', '/v1/account/recovery-codes', { password: 'wrong wrong wrong' });
    expect(denied.status).toBe(401);
    const r = await p.call(a.sessionToken, 'POST', '/v1/account/recovery-codes', { password: a.password });
    expect(r.status).toBe(200);
    const codes = z.object({ recoveryCodes: z.array(z.string()) }).parse(r.body).recoveryCodes;
    expect(codes).toHaveLength(5);
    for (const code of codes) expect(code).toMatch(/^([ABCDEFGHJKMNPQRSTVWXYZ2-9]{4}-){2}[ABCDEFGHJKMNPQRSTVWXYZ2-9]{4}$/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(await count(p.h, 'recovery_codes', `account_id = '${a.accountId}' AND revoked_at IS NULL`)).toBe(5);
  });

  it('refuses a body without the password', async () => {
    const a = await p.signUp();
    expect((await p.call(a.sessionToken, 'POST', '/v1/account/recovery-codes', {})).status).toBe(400);
  });
});

describe('the e-mail confirmation routes', () => {
  it('walk the whole way: status, start, wrong code, right code', async () => {
    const a = await p.signUp();
    expect((await p.call(a.sessionToken, 'GET', '/v1/account/email')).body).toEqual({ email: a.email, confirmed: false, pending: false });

    expect((await p.call(a.sessionToken, 'POST', '/v1/account/email/start')).status).toBe(204);
    const sent = p.h.mail.sent.at(-1);
    expect(sent?.to).toBe(a.email);
    expect((await p.call(a.sessionToken, 'GET', '/v1/account/email')).body).toEqual({ email: a.email, confirmed: false, pending: true });

    const wrong = await p.call(a.sessionToken, 'POST', '/v1/account/email/verify', { code: sent?.code === '000000' ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({ code: 'email_confirmation.code_refused' });

    expect((await p.call(a.sessionToken, 'POST', '/v1/account/email/verify', { code: sent?.code })).status).toBe(204);
    expect((await p.call(a.sessionToken, 'GET', '/v1/account/email')).body).toEqual({ email: a.email, confirmed: true, pending: false });
  });

  it('says it is already confirmed rather than sending again', async () => {
    const a = await p.signUp();
    await p.call(a.sessionToken, 'POST', '/v1/account/email/start');
    await p.call(a.sessionToken, 'POST', '/v1/account/email/verify', { code: p.h.mail.sent.at(-1)?.code });
    const again = await p.call(a.sessionToken, 'POST', '/v1/account/email/start');
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ code: 'email_confirmation.already_confirmed' });
  });

  it('refuses a code that is not six digits, and a body that is not the shape', async () => {
    const a = await p.signUp();
    await p.call(a.sessionToken, 'POST', '/v1/account/email/start');
    for (const body of [{}, { code: 123456 }, { code: '12345', extra: 1 }]) {
      expect((await p.call(a.sessionToken, 'POST', '/v1/account/email/verify', body)).status).toBe(400);
    }
    p.h.clock.advance(MINUTE);
  });
});

describe('the audit of account writes', () => {
  it('leaves a line in account_audit_log for a password change: who, the route pattern, how it ended, and no secret', async () => {
    const a = await p.signUp();
    await p.call(a.sessionToken, 'POST', '/v1/account/password', { currentPassword: a.password, newPassword: GOOD_PASSWORD.replace('correct', 'another') });
    const rows = await p.h.td.admin.query('SELECT actor_kind, actor_id, action, outcome, status FROM account_audit_log WHERE actor_id = $1', [a.accountId]);
    expect(rows.rows).toEqual([{ actor_kind: 'account', actor_id: a.accountId, action: 'POST /v1/account/password', outcome: 'ok', status: 204 }]);
    const everything = JSON.stringify((await p.h.td.admin.query('SELECT to_jsonb(t) AS row FROM account_audit_log t')).rows);
    expect(everything).not.toContain(a.password);
    expect(everything).not.toContain(a.email);
  });

  it('does not log a read', async () => {
    const a = await p.signUp();
    await p.call(a.sessionToken, 'GET', '/v1/account');
    expect(await p.h.td.admin.query('SELECT 1 FROM account_audit_log WHERE actor_id = $1', [a.accountId])).toMatchObject({ rowCount: 0 });
  });
});
