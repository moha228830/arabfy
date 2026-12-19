// UI-6, the server half: what the page is told so that it draws nothing for what
// cannot work yet. The page decides what to hide from these answers (each one
// was traced to the page code that reads it), so a change to one of them is a
// change to what a merchant sees. The browser half asks whether the parts are
// really gone: test/web/hidden.browser.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRig, type Rig } from './kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

async function body(path: string, token: string | null = rig.token): Promise<unknown> {
  return (await rig.request('GET', path, { token })).body;
}

describe('what stays hidden because the answer says nothing', () => {
  it('Google sign-in: `google` is not true', async () => {
    expect(await body('/api/auth/providers', null)).toEqual({ google: false });
  });

  it('the prices section and the currency pickers: no readable pricing answer', async () => {
    const reply = await rig.request('GET', '/api/pricing', { token: null });
    expect(reply.status).toBe(204);
  });

  it('the theme gallery and its price tabs: nothing startable, no sections', async () => {
    expect(await body('/api/sanono', null)).toEqual({ sections: [], startable: false });
  });

  it('the stack switch, the link and GitHub sources: no stacks, no import', async () => {
    expect(await body('/api/stacks')).toEqual({ stacks: [] });
    expect(await body('/api/intake')).toMatchObject({ githubImport: false, literalCopy: false });
    expect(await body('/api/github')).toEqual({ enabled: false });
  });

  it('the phone-app tab and the domains: not offered', async () => {
    expect(await body('/api/plans')).toMatchObject({ mobileApp: false, domainsEnabled: false, hosting: [], topUps: [] });
  });

  it('the balance and its top-up: no balance in the answer', async () => {
    expect(await body('/api/points')).toEqual({});
  });

  it('the model tiers and the example market: empty lists', async () => {
    expect(await body('/api/model-tiers')).toEqual({ tiers: [], defaults: {} });
    expect(await body('/api/examples', null)).toEqual({ examples: [] });
  });

  it('the services connections and the WhatsApp notices: switched off', async () => {
    expect(await body('/api/integrations')).toEqual({ enabled: false, integrations: [] });
    expect(await body('/api/notifications/whatsapp')).toEqual({ enabled: false });
  });
});
