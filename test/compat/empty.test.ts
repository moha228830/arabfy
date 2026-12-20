// The routes the page asks at load that Arabfy answers with «nothing here» (spec
// 13.3, UI-6). Each is checked twice over: the shape against nobel's recorded
// answer (UI-5), and the emptiness itself (the page draws nothing for it; whether
// it really does is asked of a real browser in test/web/hidden.browser.test.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRig, errorOf, field, objectsOf, type Rig } from './kit.ts';
import { recorded, shapeProblems } from './shapes.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

describe('the lists the page loads at start', () => {
  it.each([
    ['/api/stacks', { stacks: [] }],
    ['/api/examples', { examples: [] }],
    ['/api/sanono', { sections: [], startable: false }],
    ['/api/model-tiers', { tiers: [], defaults: {} }],
    ['/api/integrations', { enabled: false, integrations: [] }],
    ['/api/service-requests/mine', { requests: [] }],
    ['/api/github', { enabled: false }],
    ['/api/notifications/whatsapp', { enabled: false }],
    ['/api/points', {}],
    ['/api/plans', { plans: [], hosting: [], topUps: [], domainsEnabled: false, mobileApp: false }],
  ])('%s is empty, 200', async (path, expected) => {
    const reply = await rig.request('GET', path);
    expect([reply.status, reply.body]).toEqual([200, expected]);
  });

  it.each(['/api/stacks', '/api/model-tiers', '/api/integrations', '/api/service-requests/mine', '/api/sanono'])(
    '%s has nobel’s shape',
    async (path) => {
      const reply = await rig.request('GET', path);
      expect(shapeProblems(reply.body, recorded(path))).toEqual([]);
    },
  );

  it('keeps the front door’s lists open to a visitor with no session', async () => {
    for (const path of ['/api/examples', '/api/sanono', '/api/auth/providers']) {
      const reply = await rig.request('GET', path, { token: null });
      expect([path, reply.status]).toEqual([path, 200]);
    }
  });

  it('keeps what only a signed-in page asks behind a session', async () => {
    for (const path of ['/api/stacks', '/api/intake', '/api/plans', '/api/points', '/api/model-tiers', '/api/github', '/api/integrations', '/api/notifications/whatsapp', '/api/service-requests/mine']) {
      const reply = await rig.request('GET', path, { token: null });
      expect([path, reply.status, typeof errorOf(reply)]).toEqual([path, 401, 'string']);
    }
  });
});

describe('GET /api/intake', () => {
  it('has nobel’s shape, with its three lanes in its words', async () => {
    const reply = await rig.request('GET', '/api/intake');
    expect(shapeProblems(reply.body, recorded('/api/intake'))).toEqual([]);
    expect(reply.body).toMatchObject({ githubImport: false, literalCopy: false });
    const lanes = objectsOf(reply.body, 'lanes');
    expect(lanes.map((lane) => [lane.id, lane.label])).toEqual([
      ['dsh-fast', 'سريع'],
      ['dsh', 'مميّز'],
      ['dsh-pro', 'المسار الاحترافي'],
    ]);
    expect(recorded('/api/intake')).toMatchObject({ lanes });
  });

  it('offers one kind, store, so the page has a value to send', async () => {
    const reply = await rig.request('GET', '/api/intake');
    expect(field(reply.body, 'kinds')).toEqual([{ id: 'store', label: 'متجر إلكتروني', pages: 1 }]);
  });
});

describe('GET /api/pricing', () => {
  it('answers nothing the page can read, which leaves the prices and the currency pickers hidden', async () => {
    const reply = await rig.request('GET', '/api/pricing', { token: null });
    expect([reply.status, reply.text]).toEqual([204, '']);
  });
});

describe('POST /api/errors/client', () => {
  it('takes the page’s report and answers 202 {accepted: true}, with or without a session', async () => {
    const withSession = await rig.request('POST', '/api/errors/client', { body: { message: 'x is not a function', stack: 'at https://x/y?token=secret' } });
    const without = await rig.request('POST', '/api/errors/client', { token: null, body: { message: 'boom' } });
    expect([withSession.status, without.status]).toEqual([202, 202]);
    expect([withSession.body, without.body]).toEqual([{ accepted: true }, { accepted: true }]);
  });
});
