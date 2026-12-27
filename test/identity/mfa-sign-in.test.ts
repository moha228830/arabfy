// The sign-in page's two doors with two-step sign-in (spec 18.13, MFA-5): the merchant page asks for the code when the
// server says so and sends it back. Here the server's side is driven as the page drives it, over HTTP, on real Postgres;
// the page itself is exercised in a browser by test/panel/team-security.browser.test.ts.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../../src/kernel/totp.ts';
import { compatRoutes, STREAM_TIMINGS } from '../../src/modules/compat/http/routes.ts';
import { createFakes, URLS } from '../compat/fakes.ts';
import { createStartFakes } from '../compat/start-fakes.ts';
import { createFixture, type Fixture } from '../support/http-fixture.ts';
import { createHarness, freshIp, GOOD_PASSWORD, openSignups, registerAccount, type Harness } from './kit.ts';

let h: Harness;
let fx: Fixture;

beforeAll(async () => {
  h = await createHarness();
  await openSignups(h);
  const fakes = createFakes();
  fx = await createFixture({
    bare: true,
    extra: [compatRoutes({ identity: h.identity, stores: fakes.stores, clock: h.clock, urls: URLS }, STREAM_TIMINGS, createStartFakes({ authenticate: () => Promise.resolve(undefined) }, []).deps)],
  });
});

afterAll(async () => {
  await fx.server.close();
  await h.td.drop();
});

const post = (url: string, body: Record<string, unknown>) => fx.server.app.inject({ method: 'POST', url, payload: body, remoteAddress: freshIp() });

describe('signing in through the page', () => {
  it('asks for the code after the password, then signs in with it', async () => {
    const who = await registerAccount(h);
    const { secret } = await h.identity.startMfa(who.principal, { password: GOOD_PASSWORD, ip: freshIp() });
    h.clock.advance(30_000);
    const { recoveryCodes } = await h.identity.confirmMfa(who.principal, { code: totpCode(secret, h.clock.now()), ip: freshIp() });

    const asked = await post('/api/auth/login', { email: who.email, password: who.password });
    expect(asked.statusCode).toBe(401);
    expect(asked.json()).toMatchObject({ detail: 'mfa_required' });
    const wrong = await post('/api/auth/login', { email: who.email, password: who.password, mfaCode: '000000' });
    expect(wrong.json()).toMatchObject({ detail: 'mfa_required' });
    h.clock.advance(30_000);
    const signedIn = await post('/api/auth/login', { email: who.email, password: who.password, mfaCode: totpCode(secret, h.clock.now()) });
    expect(signedIn.statusCode).toBe(200);
    expect(signedIn.json()).toHaveProperty('sessionToken');

    const sheet = who.recoveryCodes[0] ?? '';
    const recovering = await post('/api/auth/recover', { email: who.email, code: sheet, password: 'a whole new passphrase' });
    expect(recovering.json()).toMatchObject({ detail: 'mfa_required' });
    const recovered = await post('/api/auth/recover', { email: who.email, code: sheet, password: 'a whole new passphrase', mfaCode: recoveryCodes[0] });
    expect(recovered.statusCode).toBe(200);
  });

  it('has the fields the page shows for it, and words for both languages', () => {
    const page = readFileSync(new URL('../../apps/web/index.html', import.meta.url), 'utf8');
    expect(page).toContain('id="mfa-code"');
    expect(page).toContain('id="recover-mfa-code"');
    expect(page).toContain("e.detail === 'mfa_required'");
    const server = readFileSync(new URL('../../apps/web/i18n/server-3.js', import.meta.url), 'utf8');
    expect(server).toContain('one of your recovery codes');
  });
});
