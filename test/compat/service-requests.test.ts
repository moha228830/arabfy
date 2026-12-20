// «اطلب موقعك» and the services the page sells (`/api/service-requests*`): a
// visitor or an account asks, the team reads it (m7), and the account that asked
// reads its own back, nobody else's. The abuse limits are asked too.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { ACCOUNT_B } from '../support/http-fixture.ts';
import { errorOf, field, objectsOf } from './kit.ts';
import { recorded, shapeProblems } from './shapes.ts';
import { PNG, WEBM } from './start-fakes.ts';
import { createStartRig, type StartRig } from './start-kit.ts';

let rig: StartRig | undefined;
async function fresh(): Promise<StartRig> {
  await rig?.close();
  rig = await createStartRig();
  return rig;
}
let current: StartRig;
beforeEach(async () => {
  current = await fresh();
});
afterAll(async () => {
  await rig?.close();
});

let counter = 0;
function ask(extra: Record<string, unknown> = {}): Record<string, unknown> {
  counter += 1;
  return { kind: 'quote', name: 'مطعم الندى', phone: '+974 5000 1234', need: `أحتاج متجرًا لمطعمي رقم ${String(counter)}`, website: '', ...extra };
}

const upload = (kind: string, body: Buffer, type: string, token: string | null = null) =>
  current.request('POST', `/api/service-requests/upload?kind=${kind}`, { token, body, headers: { 'content-type': type } });
const idOf = (reply: { body: unknown }): string => String(field(field(reply.body, 'upload'), 'id'));
const visitor = (body: object) => current.request('POST', '/api/service-requests', { token: null, body });

describe('POST /api/service-requests', () => {
  it('takes a visitor’s request, in nobel’s shape, and keeps it with no account', async () => {
    const reply = await visitor(ask());
    expect(reply.status).toBe(201);
    expect(field(reply.body, 'request')).toMatchObject({ kind: 'quote', status: 'pending', phone: '+97450001234', name: 'مطعم الندى' });
    expect(shapeProblems(field(reply.body, 'request'), objectsOf(recorded('/api/service-requests/mine'), 'requests')[0])).toEqual([]);
    expect(current.start.requestRows).toHaveLength(1);
    expect(current.start.requestRows[0]?.accountId).toBeUndefined();
  });

  it('ties a signed-in person’s request to the account, and shows it in «طلباتي» to that account only', async () => {
    const mine = await current.request('POST', '/api/service-requests', { body: ask({ need: 'أريد موقعًا لمتجر العطور الخاص بي' }) });
    expect(mine.status).toBe(201);
    const list = await current.request('GET', '/api/service-requests/mine');
    expect(objectsOf(list.body, 'requests').map((row) => row['need'])).toEqual(['أريد موقعًا لمتجر العطور الخاص بي']);
    expect(shapeProblems(list.body, recorded('/api/service-requests/mine'))).toEqual([]);
    const other = await current.request('GET', '/api/service-requests/mine', { token: current.login(ACCOUNT_B) });
    expect(other.body).toEqual({ requests: [] });
    expect((await current.request('GET', '/api/service-requests/mine', { token: null })).status).toBe(401);
  });

  it('does not show a visitor’s request to anyone, as «mine»', async () => {
    await visitor(ask());
    const list = await current.request('GET', '/api/service-requests/mine');
    expect(list.body).toEqual({ requests: [] });
  });

  it('treats a wrong token as a visitor, not as a refusal', async () => {
    const reply = await current.request('POST', '/api/service-requests', { token: 'tok_nobody', body: ask() });
    expect(reply.status).toBe(201);
    expect(current.start.requestRows[0]?.accountId).toBeUndefined();
  });

  it('answers as if it worked, and keeps nothing, when the hidden field is filled', async () => {
    const reply = await visitor(ask({ website: 'http://spam.example' }));
    expect([reply.status, reply.body]).toEqual([201, { request: { status: 'pending' } }]);
    expect(current.start.requestRows).toHaveLength(0);
  });

  it.each([
    ['an unknown kind', { kind: 'free-money' }, 'نوع الخدمة غير معروف.'],
    ['a phone that is not one', { phone: 'call me' }, 'اكتب رقم هاتف صحيحًا نصلك عليه، مثل 50909048 أو 96550909048.'],
    ['a phone that is too short', { phone: '12345' }, 'اكتب رقم هاتف صحيحًا نصلك عليه، مثل 50909048 أو 96550909048.'],
    ['a need that says nothing', { need: 'نعم' }, 'اكتب ما تحتاجه بجملة أو جملتين على الأقل.'],
  ])('refuses %s in nobel’s words', async (_name, change, message) => {
    const reply = await visitor(ask(change));
    expect([reply.status, errorOf(reply)]).toEqual([400, message]);
    expect(current.start.requestRows).toHaveLength(0);
  });

  it('keeps no address: the source is a salted hash', async () => {
    await current.request('POST', '/api/service-requests', { token: null, ip: '203.0.113.9', body: ask() });
    expect(current.start.requestRows[0]?.source).toMatch(/^[0-9a-f]{16}$/u);
    expect(JSON.stringify(current.start.requestRows)).not.toContain('203.0.113.9');
    expect(current.logs.join('')).not.toContain('203.0.113.9');
  });

  it('makes the same request twice in a few minutes one request', async () => {
    const body = ask();
    const first = await visitor(body);
    const second = await visitor(body);
    expect(field(second.body, 'request')).toEqual(field(first.body, 'request'));
    expect(current.start.requestRows).toHaveLength(1);
  });

  it('allows five different requests an hour from one caller, and asks the sixth to wait', async () => {
    for (let i = 0; i < 5; i += 1) expect((await visitor(ask())).status).toBe(201);
    const sixth = await visitor(ask());
    expect([sixth.status, errorOf(sixth)]).toEqual([429, 'أرسلت طلبات كثيرة في ساعة. سنردّ عليك قريبًا، ويمكنك المحاولة بعد قليل.']);
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThan(0);
    const another = await current.request('POST', '/api/service-requests', { token: null, ip: '198.51.100.7', body: ask() });
    expect(another.status).toBe(201);
  });
});

describe('POST /api/service-requests/upload', () => {
  it('keeps a logo and a voice note, judged by their bytes, and a request names them', async () => {
    const logo = await upload('logo', PNG, 'image/png');
    const voice = await upload('voice', WEBM, 'audio/webm;codecs=opus');
    expect([logo.status, voice.status]).toEqual([201, 201]);
    const reply = await visitor(ask({ kind: 'build', logo: idOf(logo), voice: idOf(voice) }));
    expect(field(reply.body, 'request')).toMatchObject({ kind: 'build', logo: { id: idOf(logo), mediaType: 'image/png' }, voice: { id: idOf(voice), mediaType: 'audio/webm' } });
  });

  it('drops an id it does not hold, an id already used, a file named for a kind it is not, and a file on a request that is not «build»', async () => {
    const logo = await upload('logo', PNG, 'image/png');
    const first = await visitor(ask({ kind: 'build', logo: idOf(logo), voice: idOf(logo) }));
    expect(field(first.body, 'request')).toMatchObject({ logo: { id: idOf(logo) } });
    expect(field(field(first.body, 'request'), 'voice')).toBeUndefined();
    const reused = await visitor(ask({ kind: 'build', logo: idOf(logo) }));
    expect(field(field(reused.body, 'request'), 'logo')).toBeUndefined();
    const stranger = await visitor(ask({ kind: 'build', logo: 'su_0000000000000000' }));
    expect(field(field(stranger.body, 'request'), 'logo')).toBeUndefined();
    const spare = await upload('logo', PNG, 'image/png');
    const quote = await visitor(ask({ kind: 'quote', logo: idOf(spare) }));
    expect(field(field(quote.body, 'request'), 'logo')).toBeUndefined();
  });

  it.each([
    ['an unknown kind', 'doc', PNG, 'image/png', 400, 'نوع الملف غير معروف.'],
    ['a logo that is not a picture', 'logo', Buffer.from('not a picture'), 'image/png', 400, 'الشعار صورة PNG أو JPG أو WebP.'],
    ['a voice note that is not audio', 'voice', Buffer.from('not audio'), 'audio/webm', 400, 'تعذّر قراءة التسجيل الصوتي.'],
    ['a logo over 2 MiB', 'logo', Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)]), 'image/png', 413, 'الشعار أكبر من 2 ميغابايت.'],
  ])('refuses %s', async (_name, kind, bytes, type, status, message) => {
    const reply = await upload(kind, bytes, type);
    expect([reply.status, errorOf(reply)]).toEqual([status, message]);
    expect(current.start.uploads.size).toBe(0);
  });

  it('holds a caller to twenty files an hour', async () => {
    let last = 0;
    for (let i = 0; i < 21; i += 1) last = (await upload('logo', PNG, 'image/png')).status;
    expect(last).toBe(429);
  });
});
