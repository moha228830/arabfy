// M9: what compat tells the page so the home's balance card and the editor's stop state are true (audit 7, 17).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, field, NOW, URLS, type Reply } from './kit.ts';
import { createFakeStudio, type FakeStudio } from './studio-fake.ts';

interface World {
  readonly fx: Fixture;
  readonly studio: FakeStudio;
  readonly storeId: string;
  call(method: 'GET' | 'POST', url: string, body?: object): Promise<Reply>;
}

async function world(): Promise<World> {
  const fakes = createFakes();
  const studio = createFakeStudio();
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: { ...URLS, port: 8443 }, studio: studio.studio };
  const fx = await createFixture({ bare: true, prepare: installAttachmentBody, extra: [compatRoutes(deps, { pollMs: 20, keepAliveMs: 10_000 })] });
  const token = fx.login(ACCOUNT_A);
  const storeId = fakes.addStore(ACCOUNT_A.id, { subdomain: 'perfumes' }).id;
  return {
    fx, studio, storeId,
    async call(method, url, body) {
      const response = await fx.server.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { payload: body }) });
      let parsed: unknown;
      try { parsed = response.body === '' ? undefined : JSON.parse(response.body); } catch { parsed = undefined; }
      return { status: response.statusCode, body: parsed, headers: response.headers, text: response.body };
    },
  };
}

let w: World;
beforeEach(async () => { w = await world(); });
afterEach(async () => { await w.fx.server.close(); });
const base = (): string => `/api/projects/${w.storeId}`;

describe('GET /api/points (audit 7)', () => {
  it('tells the plan’s monthly credit and what is left of it, in the page’s units, and sells nothing', async () => {
    w.studio.ledger.push({ at: NOW, storeId: w.storeId, jobId: 'j', kind: 'model', costMicroUsd: 1_200_000n });
    const points = (await w.call('GET', '/api/points')).body;
    expect(field(field(points, 'balance'), 'balance')).toBe(3800);
    expect(field(points, 'monthly')).toBe(5000);
    expect(field(points, 'topups')).toEqual([]);
    expect(field(points, 'payments')).toBe(false);
  });

  it('says zero left, not a negative, once the month’s credit is spent', async () => {
    w.studio.ledger.push({ at: NOW, storeId: w.storeId, jobId: 'j', kind: 'model', costMicroUsd: 9_000_000n });
    const points = (await w.call('GET', '/api/points')).body;
    expect(field(field(points, 'balance'), 'balance')).toBe(0);
    expect(field(points, 'monthly')).toBe(5000);
  });
});

async function stoppedFirstBuild(): Promise<string> {
  await w.call('POST', `${base()}/prompt`, { text: 'متجر عطور' });
  const job = w.studio.jobs[0];
  if (job === undefined) throw new Error('no job');
  await w.call('POST', `${base()}/stop`);
  return job.id;
}

describe('a stopped build (audit 17)', () => {
  it('/state says it was stopped and offers to carry on', async () => {
    await stoppedFirstBuild();
    const state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(false);
    expect(field(state, 'stopped')).toBeDefined();
    expect(field(state, 'resume')).toMatchObject({ allowed: true });
  });

  it('says when it was stopped, as a number of milliseconds the page can subtract (the elapsed clock read NaN)', async () => {
    await stoppedFirstBuild();
    const state = (await w.call('GET', `${base()}/state`)).body;
    const at = field(field(state, 'stopped'), 'at');
    expect(typeof at).toBe('number');
    expect(Number.isFinite(at)).toBe(true);
  });

  it('offers nothing to resume when nothing was stopped, while one works, or after a good build', async () => {
    expect(field(field((await w.call('GET', `${base()}/state`)).body, 'resume'), 'allowed')).toBe(false);
    await w.call('POST', `${base()}/prompt`, { text: 'متجر عطور' });
    expect(field(field((await w.call('GET', `${base()}/state`)).body, 'resume'), 'allowed')).toBe(false);
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.move(job.id, 'succeeded');
    expect(field(field((await w.call('GET', `${base()}/state`)).body, 'resume'), 'allowed')).toBe(false);
  });

  it('«أكمِل البناء» (a prompt with `resume`) starts a job that carries the stopped request on', async () => {
    await stoppedFirstBuild();
    const resumed = await w.call('POST', `${base()}/prompt`, { resume: true });
    expect(resumed.status).toBe(202);
    expect(w.studio.jobs).toHaveLength(2);
    expect(w.studio.jobs[0]?.kind).toBe('build');
    expect(w.studio.jobs[0]?.request).toContain('متجر عطور');
  });

  it('refuses to resume when nothing was stopped', async () => {
    const resumed = await w.call('POST', `${base()}/prompt`, { resume: true });
    expect(resumed.status).toBe(409);
    expect(w.studio.jobs).toHaveLength(0);
  });
});
