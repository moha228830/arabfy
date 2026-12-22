// Spec 11.4.1 on nobel's page: it shows and publishes the WORKING DRAFT (the head every edit meets on), not "the
// newest passed version"; and a job keeps the page language the merchant asked in. Over the fake studio, like the
// other editor route tests. What the working draft itself does is in test/themes/working-draft.test.ts.
import { z } from 'zod';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, field, NOW, URLS } from './kit.ts';
import { createFakeStudio, type FakeStudio } from './studio-fake.ts';

let fx: Fixture;
let studio: FakeStudio;
let base: string;
let call: (method: 'GET' | 'POST', url: string, body?: object) => Promise<{ status: number; body: unknown }>;

beforeEach(async () => {
  const fakes = createFakes();
  studio = createFakeStudio();
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: { ...URLS, port: 8443 }, studio: studio.studio };
  fx = await createFixture({ bare: true, prepare: installAttachmentBody, extra: [compatRoutes(deps, { pollMs: 20, keepAliveMs: 10_000 })] });
  const token = fx.login(ACCOUNT_A);
  base = `/api/projects/${fakes.addStore(ACCOUNT_A.id, { subdomain: 'perfumes' }).id}`;
  call = async (method, url, body) => {
    const response = await fx.server.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { payload: body }) });
    return { status: response.statusCode, body: response.body === '' ? undefined : (JSON.parse(response.body) as unknown) };
  };
});
afterEach(async () => {
  await fx.server.close();
});

describe('the preview and the publish button follow the working draft', () => {
  it('shows the working draft even when a newer passed version exists that is not the head, and says the live one is stale', async () => {
    const live = studio.addVersion({ status: 'published' });
    const working = studio.addVersion({});
    studio.addVersion({}); // a passed version that lost a race: newer, in the list, but not the head
    studio.setHead(working.id, 'working');

    const state = (await call('GET', `${base}/state`)).body;

    expect(field(state, 'publish')).toBe('stale');
    expect(studio.issued).toHaveLength(1);
    expect(studio.issued[0]?.endsWith(`:${working.id}`)).toBe(true);
    expect(live.status).toBe('published');
  });

  it('publishes the head, not the newest passed version', async () => {
    studio.addVersion({ status: 'published' });
    const working = studio.addVersion({});
    studio.addVersion({});
    studio.setHead(working.id, 'working');

    const answer = await call('POST', `${base}/publish`, {});

    expect(answer.status).toBe(200);
    expect(studio.published).toEqual([working.id]);
  });

  it('with no draft waiting, publish changes nothing (the live version is already the head)', async () => {
    const live = studio.addVersion({ status: 'published' });
    studio.setHead(live.id, 'published');
    expect((await call('POST', `${base}/publish`, {})).status).toBe(200);
    expect(studio.published).toEqual([]);
  });
});

describe('a job keeps the language of the page it was asked in', () => {
  it('records `ui`, and falls back to the language of the words when the page says nothing', async () => {
    expect((await call('POST', `${base}/prompt`, { text: 'متجر عطور', ui: 'en' })).status).toBe(202);
    expect(studio.jobs[0]?.uiLocale).toBe('en');
    studio.move(studio.jobs[0]?.id ?? '', 'cancelled');
    expect((await call('POST', `${base}/prompt`, { text: 'perfume shop' })).status).toBe(202);
    expect(studio.jobs[0]?.uiLocale).toBe('en');
    studio.move(studio.jobs[0]?.id ?? '', 'cancelled');
    expect((await call('POST', `${base}/prompt`, { text: 'متجر عطور' })).status).toBe(202);
    expect(studio.jobs[0]?.uiLocale).toBe('ar');
  });

  it('the chat answers in the stored language even when the request text is in the other one', async () => {
    await call('POST', `${base}/prompt`, { text: 'متجر عطور', ui: 'en' });
    studio.move(studio.jobs[0]?.id ?? '', 'running', { kind: 'step', payload: { text: 'tool', tool: 'check_theme' } });
    const messages = z.array(z.object({ role: z.string(), text: z.string() }).loose()).parse(field((await call('GET', `${base}/state`)).body, 'messages'));
    const said = messages.filter((m) => m.role === 'tool').map((m) => m.text);
    expect(said.length).toBeGreaterThan(0);
    // The merchant's own Arabic words stay as he wrote them; the step the platform shows is English.
    expect(said.join(' ')).toBe('Checking the design');
  });
});
