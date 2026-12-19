// /api/me, /api/account/email*, /api/stream-ticket: shape against nobel's recorded
// answers (UI-5), nobel's sentences, and the session rule (no session: 401 in the
// {error} shape, which is what makes the page return to its front door).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createRig, errorOf, field, NOW, type Rig } from './kit.ts';
import { missingReads, recorded, shapeProblems } from './shapes.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

describe('GET /api/me', () => {
  it('has the shape nobel sends and the fields the page reads', async () => {
    const reply = await rig.request('GET', '/api/me');
    expect(reply.status).toBe(200);
    expect(shapeProblems(reply.body, recorded('/api/me'))).toEqual([]);
    expect(missingReads(reply.body, ['email', 'maintenance'])).toEqual([]);
    expect(reply.body).toMatchObject({ email: 'owner@example.test', role: 'member', maintenance: false });
  });

  it('answers 401 with {error} when there is no session', async () => {
    const reply = await rig.request('GET', '/api/me', { token: null });
    expect(reply.status).toBe(401);
    expect(typeof errorOf(reply)).toBe('string');
  });
});

describe('GET /api/account/email', () => {
  it('answers the view the banner and the dialog read', async () => {
    const reply = await rig.request('GET', '/api/account/email');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      mail: true,
      email: 'owner@example.test',
      confirmed: false,
      pending: false,
      requestKey: expect.stringMatching(/^1\.\d+\.[0-9a-f]{32}$/u),
      welcome: 'none',
    });
  });

  it('puts the clock in the request key and a fresh one on every look', async () => {
    const first = await rig.request('GET', '/api/account/email');
    const second = await rig.request('GET', '/api/account/email');
    const keys = [first, second].map((r) => String(field(r.body, 'requestKey')));
    expect(keys[0]?.startsWith(`1.${String(NOW.getTime())}.`)).toBe(true);
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe('POST /api/account/email/start', () => {
  it('sends a code and says so', async () => {
    const reply = await rig.request('POST', '/api/account/email/start', { body: { requestKey: '1.5.abc' } });
    expect([reply.status, reply.body]).toEqual([200, { sent: true }]);
    expect(rig.fakes.calls.some((call) => call.name === 'requestEmailConfirmation')).toBe(true);
  });

  it.each([[{}], [{ requestKey: 7 }], [{ requestKey: 'k'.repeat(141) }]])('asks to reopen the request when the key is %j', async (body) => {
    const reply = await rig.request('POST', '/api/account/email/start', { body });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'أعد فتح طلب التأكيد ثم حاول مرة أخرى']);
  });

  it('tells a mail that did not go in nobel words, 502', async () => {
    rig.fakes.failNext('requestEmailConfirmation', new AppError('unavailable', 'email_confirmation.send_failed'));
    const reply = await rig.request('POST', '/api/account/email/start', { body: { requestKey: '1.5.abc' } });
    expect([reply.status, errorOf(reply)]).toEqual([502, 'تعذّر إرسال الرمز الآن — أعد المحاولة بعد قليل']);
  });

  it('tells too many requests with 429', async () => {
    rig.fakes.failNext('requestEmailConfirmation', new AppError('limit', 'email_confirmation.too_many_requests'));
    const reply = await rig.request('POST', '/api/account/email/start', { body: { requestKey: '1.5.abc' } });
    expect([reply.status, errorOf(reply)]).toEqual([429, 'طلبتَ رموزًا كثيرة — انتظر قليلًا ثمّ أعد المحاولة']);
  });
});

describe('POST /api/account/email/verify', () => {
  it('answers the view again with welcomed: false', async () => {
    const reply = await rig.request('POST', '/api/account/email/verify', { body: { code: '123456' } });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ mail: true, email: 'owner@example.test', welcomed: false });
    expect(rig.fakes.calls.findLast((call) => call.name === 'confirmEmail')?.args[1]).toEqual({ code: '123456' });
  });

  it('refuses a wrong code with 400 and nobel words', async () => {
    rig.fakes.failNext('confirmEmail', new AppError('invalid', 'email_confirmation.code_refused'));
    const reply = await rig.request('POST', '/api/account/email/verify', { body: { code: '000000' } });
    expect([reply.status, errorOf(reply)]).toEqual([400, 'الرمز غير صحيح']);
  });

  it('cuts a long code to twelve characters before it reaches the use case', async () => {
    await rig.request('POST', '/api/account/email/verify', { body: { code: '1234567890123456789' } });
    expect(rig.fakes.calls.findLast((call) => call.name === 'confirmEmail')?.args[1]).toEqual({ code: '123456789012' });
  });
});

describe('POST /api/stream-ticket', () => {
  it('trades the session for a one-use ticket, so the token never travels in an address', async () => {
    const reply = await rig.request('POST', '/api/stream-ticket');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ticket: 'a'.repeat(43), expiresAt: NOW.getTime() + 60_000 });
    expect(rig.fakes.calls.findLast((call) => call.name === 'issueStreamTicket')?.args).toEqual([rig.token]);
  });

  it('needs a session', async () => {
    const reply = await rig.request('POST', '/api/stream-ticket', { token: null });
    expect(reply.status).toBe(401);
  });
});
