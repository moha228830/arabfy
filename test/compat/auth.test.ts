// The auth doors of nobel's page (index.html `auth-submit`, `recover-submit`, the
// recovery sheet): the shape of each answer (UI-5), nobel's sentences for each
// refusal, and the status the page branches on (401 shows the guidance line, a
// 401 with a session ends it, 429 states its wait).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { CODES, createRig, errorOf, type Rig } from './kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

function lastCall(name: string): unknown[] {
  const found = rig.fakes.calls.findLast((call) => call.name === name);
  if (found === undefined) throw new Error(`${name} was not called`);
  return [...found.args];
}

describe('POST /api/auth/register', () => {
  it('answers the session, the role and the recovery sheet, once', async () => {
    const reply = await rig.request('POST', '/api/auth/register', { token: null, body: { email: ' Owner@Example.test ', password: 'correct horse battery' } });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ sessionToken: 'tok_registered', email: 'owner@example.test', role: 'member', recoveryCodes: CODES });
  });

  it('hands the address trimmed, the password untouched and the caller address to the use case', async () => {
    await rig.request('POST', '/api/auth/register', { token: null, body: { email: '  a@b.test ', password: ' keep my spaces ' } });
    expect(lastCall('register')[0]).toEqual({ email: 'a@b.test', password: ' keep my spaces ', ip: expect.any(String) });
  });

  it('asks for the empty box in nobel words, with a 400, before any use case runs', async () => {
    const before = rig.fakes.calls.length;
    const noEmail = await rig.request('POST', '/api/auth/register', { token: null, body: { email: '  ', password: 'x' } });
    expect([noEmail.status, errorOf(noEmail)]).toEqual([400, 'اكتب بريدك الإلكتروني في الخانة الأولى.']);
    const noPassword = await rig.request('POST', '/api/auth/register', { token: null, body: { email: 'a@b.test' } });
    expect([noPassword.status, errorOf(noPassword)]).toEqual([400, 'اكتب كلمة المرور في الخانة الثانية.']);
    expect(rig.fakes.calls.length).toBe(before);
  });

  it('signs an existing address in when its own password is given (nobel: no sheet in the answer)', async () => {
    rig.fakes.failNext('register', new AppError('unauthenticated', 'auth.refused'));
    const reply = await rig.request('POST', '/api/auth/register', { token: null, body: { email: 'old@example.test', password: 'correct horse battery' } });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ sessionToken: 'tok_login', email: 'old@example.test', role: 'member' });
  });

  it('refuses a taken address with a wrong password like a wrong sign-in: 401, the credential sentence', async () => {
    rig.fakes.failNext('register', new AppError('unauthenticated', 'auth.refused'));
    rig.fakes.failNext('login', new AppError('unauthenticated', 'auth.refused'));
    // The second failure is armed by name, so it is consumed by the fallback sign-in.
    const reply = await rig.request('POST', '/api/auth/register', { token: null, body: { email: 'old@example.test', password: 'wrong wrong wrong' } });
    expect([reply.status, errorOf(reply)]).toEqual([401, 'البريد أو كلمة المرور غير صحيحة']);
  });

  it.each([
    ['password.too_short', 400, 'كلمة المرور قصيرة — 10 محارف على الأقل. جملة قصيرة تتذكّرها أفضل من كلمة معقّدة تنساها.'],
    ['password.too_long', 400, 'كلمة المرور طويلة — 256 محرفًا كحدّ أقصى.'],
    ['email.invalid', 400, 'البريد غير صالح'],
    ['signup.invite_only', 401, 'البريد أو كلمة المرور غير صحيحة'],
  ] as const)('%s is %i and says: %s', async (code, status, words) => {
    rig.fakes.failNext('register', new AppError(status === 401 ? 'forbidden' : 'invalid', code));
    const reply = await rig.request('POST', '/api/auth/register', { token: null, body: { email: 'a@b.test', password: 'whatever' } });
    expect([reply.status, errorOf(reply)]).toEqual([status, words]);
  });

  it('answers a refused attempt budget with 429, the wait in minutes and a retry-after header', async () => {
    rig.fakes.failNext('register', new AppError('limit', 'auth.rate_limited', { details: { retryAfterSeconds: 125 } }));
    const reply = await rig.request('POST', '/api/auth/register', { token: null, body: { email: 'a@b.test', password: 'whatever' } });
    expect([reply.status, errorOf(reply), reply.headers['retry-after']]).toEqual([429, 'محاولات دخول كثيرة لهذا البريد. انتظر 3 دقيقة ثمّ أعد المحاولة.', '125']);
  });
});

describe('POST /api/auth/login', () => {
  it('answers the session and the role, with no sheet', async () => {
    const reply = await rig.request('POST', '/api/auth/login', { token: null, body: { email: 'Owner@Example.test', password: 'correct horse battery' } });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ sessionToken: 'tok_login', email: 'owner@example.test', role: 'member' });
  });

  it('refuses a wrong password or an unknown address with the one credential sentence and a 401', async () => {
    rig.fakes.failNext('login', new AppError('unauthenticated', 'auth.refused'));
    const reply = await rig.request('POST', '/api/auth/login', { token: null, body: { email: 'a@b.test', password: 'nope nope nope' } });
    expect([reply.status, errorOf(reply)]).toEqual([401, 'البريد أو كلمة المرور غير صحيحة']);
  });

  it('names the empty box and does not call the use case', async () => {
    const before = rig.fakes.calls.length;
    const reply = await rig.request('POST', '/api/auth/login', { token: null, body: { email: 'a@b.test', password: '' } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'اكتب كلمة المرور في الخانة الثانية.']);
    expect(rig.fakes.calls.length).toBe(before);
  });

  it('treats a body that is not an object as invalid, in the {error} shape', async () => {
    const reply = await rig.request('POST', '/api/auth/login', { token: null, body: '[1,2]', headers: { 'content-type': 'application/json' } });
    expect(reply.status).toBe(400);
    expect(typeof errorOf(reply)).toBe('string');
  });
});

describe('POST /api/auth/recover', () => {
  const body = { email: 'a@b.test', code: 'abcd efgh jkmn', password: 'a brand new password' };

  it('answers the session, the role and how many codes are left', async () => {
    const reply = await rig.request('POST', '/api/auth/recover', { token: null, body });
    expect(reply.body).toEqual({ sessionToken: 'tok_recovered', email: 'a@b.test', role: 'member', remaining: 4 });
    expect(lastCall('recover')[0]).toEqual({ email: 'a@b.test', code: 'abcd efgh jkmn', newPassword: 'a brand new password', ip: expect.any(String) });
  });

  it('refuses a wrong or spent code with the recovery sentence, not the password one', async () => {
    rig.fakes.failNext('recover', new AppError('unauthenticated', 'auth.refused'));
    const reply = await rig.request('POST', '/api/auth/recover', { token: null, body });
    expect([reply.status, errorOf(reply)]).toEqual([401, 'البريد أو رمز الاستعادة غير صحيح']);
  });

  it('says how long a recovery code is when it is malformed', async () => {
    rig.fakes.failNext('recover', new AppError('invalid', 'recovery.code_malformed'));
    const reply = await rig.request('POST', '/api/auth/recover', { token: null, body });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'رمز الاستعادة 12 محرفًا — انسخه كما هو مكتوب في ورقتك.']);
  });

  it.each([
    [{ email: '', code: 'x', password: 'x' }, 'اكتب بريدك الإلكتروني في الخانة الأولى.'],
    [{ email: 'a@b.test', code: '', password: 'x' }, 'اكتب أحد رموز الاستعادة التي حفظتها عند إنشاء حسابك.'],
    [{ email: 'a@b.test', code: 'x', password: '' }, 'اكتب كلمة المرور الجديدة في الخانة الأخيرة.'],
  ])('names the empty box (%j)', async (sent, words) => {
    const reply = await rig.request('POST', '/api/auth/recover', { token: null, body: sent });
    expect([reply.status, errorOf(reply)]).toEqual([400, words]);
  });
});

describe('POST /api/auth/logout', () => {
  it('ends the session named by the header and says so', async () => {
    const reply = await rig.request('POST', '/api/auth/logout', { token: 'tok_to_end' });
    expect([reply.status, reply.body]).toEqual([200, { signedOut: true }]);
    expect(lastCall('logout')).toEqual(['tok_to_end']);
  });

  it('answers the same for a session already dead, and with no header at all', async () => {
    const before = rig.fakes.calls.filter((call) => call.name === 'logout').length;
    const none = await rig.request('POST', '/api/auth/logout', { token: null });
    expect([none.status, none.body]).toEqual([200, { signedOut: true }]);
    expect(rig.fakes.calls.filter((call) => call.name === 'logout').length).toBe(before);
  });
});

describe('POST /api/auth/codes', () => {
  it('answers a new recovery sheet for the signed-in account', async () => {
    const reply = await rig.request('POST', '/api/auth/codes', { body: { password: 'correct horse battery' } });
    expect([reply.status, reply.body]).toEqual([200, { recoveryCodes: CODES }]);
    expect(lastCall('regenerateRecoveryCodes')[1]).toEqual({ password: 'correct horse battery', ip: expect.any(String) });
  });

  it('asks for the current password when it is empty', async () => {
    const reply = await rig.request('POST', '/api/auth/codes', { body: { password: '' } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'اكتب كلمة مرورك الحاليّة لتأكيد هويّتك.']);
  });

  it('answers a wrong password 403 with the credential sentence: 401 would end the session the page holds', async () => {
    rig.fakes.failNext('regenerateRecoveryCodes', new AppError('unauthenticated', 'auth.refused'));
    const reply = await rig.request('POST', '/api/auth/codes', { body: { password: 'wrong wrong wrong' } });
    expect([reply.status, errorOf(reply)]).toEqual([403, 'البريد أو كلمة المرور غير صحيحة']);
  });

  it('needs a session', async () => {
    const reply = await rig.request('POST', '/api/auth/codes', { token: null, body: { password: 'x' } });
    expect(reply.status).toBe(401);
    expect(typeof errorOf(reply)).toBe('string');
  });
});

describe('GET /api/auth/providers', () => {
  it('says no Google door, so the page keeps its buttons hidden', async () => {
    const reply = await rig.request('GET', '/api/auth/providers', { token: null });
    expect([reply.status, reply.body]).toEqual([200, { google: false }]);
  });
});
