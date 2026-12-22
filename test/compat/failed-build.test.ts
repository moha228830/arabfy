// R7-2: what /state tells the page about a request that ended badly. The page draws a failed preview, a short
// pill, a disabled «نشر» and «أعد المحاولة» from these facts alone (`built`, `failure`, the verdict), so each is
// pinned here, in both languages, for a project that never built and for one that did.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, field, NOW, URLS } from './kit.ts';
import { createFakeStudio, type FakeStudio } from './studio-fake.ts';

interface World {
  readonly fx: Fixture;
  readonly studio: FakeStudio;
  readonly storeId: string;
  token: string;
}

let w: World;
beforeEach(async () => {
  const fakes = createFakes();
  const studio = createFakeStudio();
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: { ...URLS, port: 8443 }, studio: studio.studio };
  const fx = await createFixture({ bare: true, prepare: installAttachmentBody, extra: [compatRoutes(deps, { pollMs: 20, keepAliveMs: 10_000 })] });
  w = { fx, studio, storeId: fakes.addStore(ACCOUNT_A.id, { subdomain: 'perfumes' }).id, token: fx.login(ACCOUNT_A) };
});
afterEach(async () => { await w.fx.server.close(); });

async function state(): Promise<unknown> {
  const response = await w.fx.server.app.inject({ method: 'GET', url: `/api/projects/${w.storeId}/state`, headers: { authorization: `Bearer ${w.token}` } });
  return JSON.parse(response.body);
}

async function failedJob(request: string, reason: 'engine_error' | 'provider_unavailable'): Promise<void> {
  await w.fx.server.app.inject({ method: 'POST', url: `/api/projects/${w.storeId}/prompt`, headers: { authorization: `Bearer ${w.token}` }, payload: { text: request } });
  const job = w.studio.jobs[0];
  if (job === undefined) throw new Error('no job');
  w.studio.move(job.id, 'failed');
  const moved = w.studio.jobs[0];
  if (moved !== undefined) w.studio.jobs[0] = { ...moved, failureReason: reason };
}

describe('a project whose first build failed', () => {
  it('says it was never built, and the pill is short, one sentence, with no reason doubled into it', async () => {
    await failedJob('متجر ساعات', 'engine_error');
    const answer = await state();
    expect(field(answer, 'built')).toBe(false);
    const verdict = field(answer, 'verdict');
    expect(field(verdict, 'kind')).toBe('build-failed');
    const label = String(field(verdict, 'label'));
    expect(label.length).toBeLessThanOrEqual(24);
    expect(label.match(/تعذّر/gu)).toHaveLength(1);
  });

  it('carries the reason and the words to send again, in Arabic', async () => {
    await failedJob('متجر ساعات', 'engine_error');
    expect(field(await state(), 'failure')).toEqual({ text: 'تعذّر إكمال البناء. جرّب مرة أخرى.', retry: 'متجر ساعات' });
  });

  it('carries them in English for a request written in English', async () => {
    await failedJob('a watch store', 'provider_unavailable');
    expect(field(await state(), 'failure')).toEqual({ text: 'The AI provider had a temporary problem. Try again in a moment.', retry: 'a watch store' });
  });
});

describe('a project that was built, whose last request failed', () => {
  it('stays built, and still says how the request ended', async () => {
    w.studio.addVersion({ status: 'passed' });
    await failedJob('غيّر اللون', 'engine_error');
    const answer = await state();
    expect(field(answer, 'built')).toBe(true);
    expect(field(field(answer, 'verdict'), 'kind')).toBe('edit-failed');
    expect(field(field(answer, 'failure'), 'retry')).toBe('غيّر اللون');
  });
});

describe('a project with nothing failed', () => {
  it('has no failure', async () => {
    expect(field(await state(), 'failure')).toBeUndefined();
    expect(field(await state(), 'built')).toBe(false);
  });
});
