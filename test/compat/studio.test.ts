// The editor's routes (spec 13.3), over a fake studio: what the page is told for a request, a
// file, the stop button, `/state`, the live feed, the versions, publishing, the balance and the tiers.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, previewFrameSource } from '../../src/modules/compat/http/routes.ts';
import { installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, ACCOUNT_B, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, errorOf, field, NOW, objectsOf, URLS, type Fakes, type Reply } from './kit.ts';
import { createFakeStudio, IDLE_MS, type FakeStudio } from './studio-fake.ts';

interface World {
  readonly fx: Fixture;
  readonly fakes: Fakes;
  readonly studio: FakeStudio;
  readonly clock: ReturnType<typeof createFixedClock>;
  readonly storeId: string;
  readonly token: string;
  call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object | string, headers?: Record<string, string>, token?: string | null): Promise<Reply>;
}

const FAST = { pollMs: 20, keepAliveMs: 10_000 };

async function world(withStudio = true): Promise<World> {
  const fakes = createFakes();
  const studio = createFakeStudio();
  const clock = createFixedClock(NOW);
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock, urls: { ...URLS, port: 8443 }, ...(withStudio ? { studio: studio.studio } : {}) };
  const fx = await createFixture({ bare: true, prepare: installAttachmentBody, extra: [compatRoutes(deps, FAST)] });
  const token = fx.login(ACCOUNT_A);
  const storeId = fakes.addStore(ACCOUNT_A.id, { subdomain: 'perfumes' }).id;
  return {
    fx, fakes, studio, clock, storeId, token,
    async call(method, url, body, headers, as) {
      const bearer = as === undefined ? token : as;
      const response = await fx.server.app.inject({
        method, url, headers: { ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }), ...headers },
        ...(body === undefined ? {} : { payload: body }),
      });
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

describe('POST /api/projects/:id/prompt', () => {
  it('starts a build job for the store with the merchant\'s words, and a second one while it works is refused', async () => {
    const first = await w.call('POST', `${base()}/prompt`, { text: 'متجر عطور' });
    expect(first.status).toBe(202);
    expect(w.studio.jobs).toHaveLength(1);
    expect(w.studio.jobs[0]?.kind).toBe('build');
    expect(w.studio.jobs[0]?.request).toContain('متجر عطور');
    const second = await w.call('POST', `${base()}/prompt`, { text: 'وأضف صفحة' });
    expect(second.status).toBe(409);
    expect(typeof errorOf(second)).toBe('string');
  });

  it('after a version exists, a request is an edit', async () => {
    w.studio.addVersion({});
    await w.call('POST', `${base()}/prompt`, { text: 'غيّر اللون' });
    expect(w.studio.jobs[0]?.kind).toBe('edit');
  });

  it('answers the question a waiting job asked instead of starting another', async () => {
    await w.call('POST', `${base()}/prompt`, { text: 'متجر' });
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.move(job.id, 'waiting_answer', { kind: 'question', payload: { text: 'أي لون؟\n- أحمر\n- أزرق' } });
    const answered = await w.call('POST', `${base()}/prompt`, { text: 'أحمر', refs: [], ui: 'ar' });
    expect(answered.status).toBe(202);
    expect(w.studio.jobs).toHaveLength(1);
    expect(w.studio.jobs[0]?.state).toBe('running');
  });

  it('refuses an empty request with 400 and an error', async () => {
    const reply = await w.call('POST', `${base()}/prompt`, { text: '   ' });
    expect(reply.status).toBe(400);
    expect(typeof errorOf(reply)).toBe('string');
  });

  it('is 402 when the month\'s budget is spent', async () => {
    w.studio.cap = 0n;
    const reply = await w.call('POST', `${base()}/prompt`, { text: 'متجر' });
    expect(reply.status).toBe(402);
  });

  it('is 404 for another account\'s store and 401 without a session', async () => {
    const other = w.fx.login(ACCOUNT_B);
    expect((await w.call('POST', `${base()}/prompt`, { text: 'x' }, undefined, other)).status).toBe(404);
    expect((await w.call('POST', `${base()}/prompt`, { text: 'x' }, undefined, null)).status).toBe(401);
    expect(w.studio.jobs).toHaveLength(0);
  });
});

describe('/api/projects/:id/attachments', () => {
  it('keeps a file, lists it, and gives it to the next job to read through read_upload, never into the request', async () => {
    const put = await w.call('POST', `${base()}/attachments?name=menu.txt`, 'قهوة 10 ريال', { 'content-type': 'text/plain' });
    expect(put.status).toBe(200);
    const file = field(put.body, 'file');
    expect(file).toMatchObject({ name: 'menu.txt' });
    expect(objectsOf((await w.call('GET', `${base()}/attachments`)).body, 'files')).toHaveLength(1);
    await w.call('POST', `${base()}/prompt`, { text: 'ابنِ' });
    const job = w.studio.jobs[0];
    expect(job?.request).not.toContain('قهوة 10 ريال');
    expect(job?.request).toContain('read_upload');
    expect(w.studio.shelf.forJob(w.storeId, job?.id ?? '').map((f) => f.name)).toEqual(['menu.txt']);
    // The shelf is empty once a job has them, and the page's own text stops at the merchant's words.
    expect(objectsOf((await w.call('GET', `${base()}/attachments`)).body, 'files')).toHaveLength(0);
  });

  it('refuses a file over 6 MiB with 413, and a disguised or unknown type with 415, keeping nothing', async () => {
    const big = Buffer.alloc(6 * 1024 * 1024 + 1, 0x61);
    expect((await w.call('POST', `${base()}/attachments?name=big.txt`, big, { 'content-type': 'text/plain' })).status).toBe(413);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
    expect((await w.call('POST', `${base()}/attachments?name=menu.pdf`, png, { 'content-type': 'application/pdf' })).status).toBe(415);
    expect((await w.call('POST', `${base()}/attachments?name=run.exe`, 'MZ', { 'content-type': 'application/zip' })).status).toBe(415);
    expect(objectsOf((await w.call('GET', `${base()}/attachments`)).body, 'files')).toHaveLength(0);
  });

  it('removes a file by id and answers 404 for one that is not there', async () => {
    const put = await w.call('POST', `${base()}/attachments?name=a.txt`, 'x', { 'content-type': 'text/plain' });
    const id = field(field(put.body, 'file'), 'id');
    expect((await w.call('DELETE', `${base()}/attachments?id=${String(id)}`)).status).toBe(200);
    expect((await w.call('DELETE', `${base()}/attachments?id=${String(id)}`)).status).toBe(404);
  });
});

describe('a project that is not the callers (TEN-5)', () => {
  const ROUTES: readonly (readonly [string, 'GET' | 'POST' | 'PUT' | 'DELETE', string, object | undefined])[] = [
    ['POST /api/projects/:id/attachments', 'POST', 'attachments?name=a.txt', undefined],
    ['GET /api/projects/:id/attachments', 'GET', 'attachments', undefined],
    ['DELETE /api/projects/:id/attachments', 'DELETE', 'attachments?id=f_1', undefined],
    ['GET /api/projects/:id/versions', 'GET', 'versions', undefined],
    ['POST /api/projects/:id/revert', 'POST', 'revert', { versionId: 'x' }],
    ['POST /api/projects/:id/publish', 'POST', 'publish', {}],
    ['PUT /api/projects/:id/tier', 'PUT', 'tier', { tierId: 'balanced' }],
    ['GET /api/projects/:id/launch', 'GET', 'launch', undefined],
  ];

  it.each(ROUTES)('%s from another account answers «no such project», and nothing is kept', async (_key, method, path, body) => {
    const other = w.fx.login(ACCOUNT_B);
    const reply = await w.call(method, `${base()}/${path}`, body ?? (method === 'POST' ? 'x' : undefined), method === 'POST' && body === undefined ? { 'content-type': 'text/plain' } : undefined, other);
    expect(reply.status).toBe(404);
    expect(w.studio.shelf.forJob(w.storeId, '')).toEqual([]);
    expect(await w.studio.studio.tierChoices.get(w.storeId)).toBeUndefined();
  });
});

describe('POST /api/projects/:id/stop', () => {
  it('stops the running job and says so; with nothing running it is not an error', async () => {
    expect(field((await w.call('POST', `${base()}/stop`)).body, 'stopped')).toBe(false);
    await w.call('POST', `${base()}/prompt`, { text: 'متجر' });
    const stopped = await w.call('POST', `${base()}/stop`);
    expect(stopped.status).toBe(200);
    expect(field(stopped.body, 'stopped')).toBe(true);
    expect(field(stopped.body, 'uncut')).toBe(0);
    expect(w.studio.stopped).toHaveLength(1);
  });
});

describe('GET /api/projects/:id/state', () => {
  it('is idle with a ready preview and no link before anything is built', async () => {
    const state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(false);
    expect(field(state, 'preview')).toMatchObject({ state: 'ready' });
    expect(field(field(state, 'preview'), 'url')).toBeUndefined();
    expect(field(state, 'publish')).toBe('never');
  });

  it('reads busy, the transcript and the open question from the job\'s events and status', async () => {
    await w.call('POST', `${base()}/prompt`, { text: 'متجر عطور' });
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.move(job.id, 'running', { kind: 'step', payload: { text: 'أبدأ بالتصميم' } });
    let state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(true);
    const texts = objectsOf(state, 'messages').map((message) => message['text']);
    expect(texts).toContain('متجر عطور');
    expect(texts).toContain('أبدأ بالتصميم');

    w.studio.move(job.id, 'waiting_answer', { kind: 'question', payload: { text: 'أي لون؟\n- أحمر\n- أزرق' } });
    state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(state, 'question')).toMatchObject({ ask: expect.stringContaining('أي لون') as unknown, options: [{ label: 'أحمر' }, { label: 'أزرق' }] });
    expect(field(field(state, 'status'), 'busy')).toBe(true);

    w.studio.move(job.id, 'cancelled');
    state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(false);
    expect(field(state, 'question')).toBeUndefined();
    expect(field(state, 'stopped')).toBeDefined();
  });

  it('costs the job from the ledger', async () => {
    await w.call('POST', `${base()}/prompt`, { text: 'متجر' });
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.ledger.push({ at: NOW, storeId: w.storeId, jobId: job.id, kind: 'model', costMicroUsd: 250_000n });
    const state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'turnSpend'), 'usd')).toBeCloseTo(0.25);
  });

  it('shows the newest version in the preview with the full origin and port, and the live link', async () => {
    w.studio.addVersion({ status: 'published' });
    const state = (await w.call('GET', `${base()}/state`)).body;
    const url = String(field(field(state, 'preview'), 'url'));
    expect(url).toMatch(/^https:\/\/[0-9]{20}--perfumes\.stores\.test:8443$/u);
    expect(field(state, 'publish')).toBe('live');
    expect(String(field(state, 'liveUrl'))).toContain('perfumes');
    expect(String(field(state, 'liveUrl'))).toContain(':8443');
  });

  it('keeps one preview token while the merchant works, and renews it after the idle time', async () => {
    w.studio.addVersion({});
    const urlOf = async (): Promise<string> => String(field(field((await w.call('GET', `${base()}/state`)).body, 'preview'), 'url'));
    const first = await urlOf();
    for (let i = 0; i < 5; i += 1) {
      w.clock.advance(30 * 60 * 1000);
      expect(await urlOf()).toBe(first);
    }
    expect(w.studio.issued).toHaveLength(1);
    expect(w.studio.renewed.length).toBeGreaterThanOrEqual(5);
    w.clock.advance(IDLE_MS + 1);
    expect(await urlOf()).not.toBe(first);
    expect(w.studio.issued).toHaveLength(2);
  });

  it('moves to a new token when a new version is what the preview shows', async () => {
    w.studio.addVersion({});
    const before = String(field(field((await w.call('GET', `${base()}/state`)).body, 'preview'), 'url'));
    w.studio.addVersion({});
    const after = String(field(field((await w.call('GET', `${base()}/state`)).body, 'preview'), 'url'));
    expect(after).not.toBe(before);
  });

  it('is {error} 404 for another account, and 503 when the studio is off', async () => {
    const other = w.fx.login(ACCOUNT_B);
    const refused = await w.call('GET', `${base()}/state`, undefined, undefined, other);
    expect(refused.status).toBe(404);
    expect(typeof errorOf(refused)).toBe('string');
    const off = await world(false);
    const reply = await off.call('GET', `/api/projects/${off.storeId}/state`);
    expect(reply.status).toBe(503);
    expect(typeof errorOf(reply)).toBe('string');
    await off.fx.server.close();
  });
});

describe('versions, revert and publish', () => {
  it('lists the versions newest first as id, label, at, changed', async () => {
    w.studio.addVersion({ label: 'الأول', changedFiles: 3 });
    w.studio.addVersion({ label: 'الثاني', changedFiles: 1 });
    const reply = await w.call('GET', `${base()}/versions`);
    expect(reply.status).toBe(200);
    const rows = objectsOf(reply.body, 'versions');
    expect(rows.map((row) => row['label'])).toEqual(['الثاني', 'الأول']);
    expect(rows[0]).toMatchObject({ changed: 1 });
    expect(typeof rows[0]?.['at']).toBe('number');
  });

  it('reverts to an earlier version as a new draft and refuses an unknown one', async () => {
    const old = w.studio.addVersion({ label: 'قديم' });
    w.studio.addVersion({ label: 'جديد' });
    const reverted = await w.call('POST', `${base()}/revert`, { versionId: old.id });
    expect(reverted.status).toBe(200);
    expect(w.studio.versions).toHaveLength(3);
    const missing = await w.call('POST', `${base()}/revert`, { versionId: '00000000-0000-4000-8000-000000000000' });
    expect(missing.status).toBe(404);
    expect(typeof errorOf(missing)).toBe('string');
  });

  it('publishes the draft and answers the live link; with nothing built it is refused', async () => {
    const none = await w.call('POST', `${base()}/publish`);
    expect(none.status).toBeGreaterThanOrEqual(400);
    expect(typeof errorOf(none)).toBe('string');
    const draft = w.studio.addVersion({});
    const done = await w.call('POST', `${base()}/publish`);
    expect(done.status).toBe(200);
    expect(String(field(done.body, 'liveUrl'))).toContain('perfumes');
    expect(w.studio.published).toEqual([draft.id]);
  });
});

describe('what publishing says about the store\'s standing', () => {
  it('tells the page the store is still waiting for the platform\'s review, so it does not claim the site is live', async () => {
    w.studio.addVersion({});
    const done = await w.call('POST', `${base()}/publish`);
    expect(done.status).toBe(200);
    expect(field(done.body, 'storeStatus')).toBe('pending_review');
  });

  it('tells the page the store is active once the platform approved it', async () => {
    const approved = w.fakes.addStore(ACCOUNT_A.id, { subdomain: 'approved', status: 'active' });
    w.studio.addVersion({});
    const done = await w.call('POST', `/api/projects/${approved.id}/publish`);
    expect(done.status).toBe(200);
    expect(field(done.body, 'storeStatus')).toBe('active');
  });
});

describe('the balance, the statement and the tiers', () => {
  it('tells the balance in the page\'s units (1000 to the dollar) and the build floor', async () => {
    w.studio.ledger.push({ at: NOW, storeId: w.storeId, jobId: 'j', kind: 'model', costMicroUsd: 1_000_000n });
    const points = (await w.call('GET', '/api/points')).body;
    expect(field(field(points, 'balance'), 'balance')).toBe(4000);
    expect(field(points, 'buildFloor')).toBe(500);
  });

  it('lists the ledger rows newest first with the balance after each', async () => {
    w.studio.ledger.push(
      { at: new Date(NOW.getTime() - 1000), storeId: w.storeId, jobId: 'j2', kind: 'model', costMicroUsd: 2_000_000n },
      { at: new Date(NOW.getTime() - 2000), storeId: w.storeId, jobId: 'j1', kind: 'model', costMicroUsd: 1_000_000n },
    );
    const statement = (await w.call('GET', '/api/points/statement')).body;
    const rows = objectsOf(statement, 'rows');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ units: -2000, balanceAfter: 2000, projectId: w.storeId });
    expect(rows[1]).toMatchObject({ units: -1000, balanceAfter: 4000 });
  });

  it('lists the tiers and accepts a known one, refusing an unknown one', async () => {
    const tiers = (await w.call('GET', '/api/model-tiers')).body;
    expect(objectsOf(tiers, 'tiers')[0]).toMatchObject({ id: 'balanced' });
    expect(field((await w.call('PUT', `${base()}/tier`, { tierId: 'balanced' })).body, 'tierId')).toBe('balanced');
    expect((await w.call('PUT', `${base()}/tier`, { tierId: 'nope' })).status).toBe(400);
  });

  it('keeps the choice per store and tells it back in /state and in the project list, defaulting to the platform\'s', async () => {
    expect(field((await w.call('GET', `${base()}/state`)).body, 'tierId')).toBe('balanced');
    await w.call('PUT', `${base()}/tier`, { tierId: 'deep' });
    expect(field((await w.call('GET', `${base()}/state`)).body, 'tierId')).toBe('deep');
    const listed = objectsOf((await w.call('GET', '/api/projects')).body, 'projects');
    expect(listed.find((p) => p['projectId'] === w.storeId)).toMatchObject({ tierId: 'deep' });
    expect(field(field((await w.call('POST', `${base()}/open`)).body, 'project'), 'tierId')).toBe('deep');
  });

  it('offers the one free hosting as the plan the site is on, so the publish steps can go on', async () => {
    const plans = (await w.call('GET', `/api/plans?projectId=${w.storeId}`)).body;
    expect(field(plans, 'current')).toBe('sawiha');
    expect(objectsOf(plans, 'plans')).toMatchObject([{ id: 'sawiha', priceYearUsd: 0, action: 'unavailable' }]);
  });

  it('says nothing to draw when the studio is off', async () => {
    const off = await world(false);
    expect((await off.call('GET', '/api/points')).body).toEqual({});
    expect(field((await off.call('GET', '/api/model-tiers')).body, 'tiers')).toEqual([]);
    await off.fx.server.close();
  });
});

async function open(ticket: string | undefined): Promise<{ status: number; read(until: string, ms?: number): Promise<string>; close(): void }> {
  if (!w.fx.server.app.server.listening) await w.fx.server.app.listen({ port: 0, host: '127.0.0.1' });
  const address = w.fx.server.app.server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  const abort = new AbortController();
  const response = await fetch(`http://127.0.0.1:${String(port)}${base()}/events${ticket === undefined ? '' : `?ticket=${ticket}`}`, { signal: abort.signal });
  const reader = response.body?.getReader();
  let seen = '';
  return {
    status: response.status,
    async read(until, ms = 3000) {
      const deadline = Date.now() + ms;
      while (!seen.includes(until) && Date.now() < deadline) {
        const chunk = await Promise.race([reader?.read(), new Promise<undefined>((r) => setTimeout(() => r(undefined), 100))]);
        if (chunk !== undefined && !chunk.done) seen += new TextDecoder().decode(chunk.value);
      }
      return seen;
    },
    close: () => abort.abort(),
  };
}


describe('GET /api/projects/:id/events', () => {
  it('refuses without a ticket, with an unknown ticket, and a ticket that was already used', async () => {
    expect((await w.call('GET', `${base()}/events`, undefined, undefined, null)).status).toBe(401);
    expect((await w.call('GET', `${base()}/events?ticket=nope`, undefined, undefined, null)).status).toBe(401);
    w.fakes.tickets.set('once', ACCOUNT_A);
    const first = await open('once');
    expect(first.status).toBe(200);
    first.close();
    const again = await open('once');
    expect(again.status).toBe(401);
    again.close();
  });

  it('is 404 when the ticket is for another account\'s project', async () => {
    w.fakes.tickets.set('t-b', ACCOUNT_B);
    const reply = await w.call('GET', `${base()}/events?ticket=t-b`, undefined, undefined, null);
    expect(reply.status).toBe(404);
  });

  it('streams the job\'s news in the page\'s names, as {type, payload} data frames', async () => {
    await w.call('POST', `${base()}/prompt`, { text: 'متجر' });
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.fakes.tickets.set('live', ACCOUNT_A);
    const stream = await open('live');
    expect(stream.status).toBe(200);
    await stream.read(': open');
    w.studio.move(job.id, 'running', { kind: 'step', payload: { text: 'أفكر في الألوان' } });
    w.studio.move(job.id, 'running', { kind: 'step', payload: { tool: 'write_file' } });
    const text = await stream.read('tool.result');
    stream.close();
    expect(text).toContain('"type":"turn.started"');
    expect(text).toContain('"type":"assistant.delta"');
    expect(text).toContain('أفكر في الألوان');
    expect(text).toContain('"type":"tool.call.started"');
    expect(text).toContain('"type":"tool.result"');
  });
});

describe('GET and PUT /api/projects/:id/launch', () => {
  it('say that no launch is pending, for the owner, and 404 for anyone else', async () => {
    expect((await w.call('GET', `${base()}/launch`)).body).toEqual({ launch: null });
    expect((await w.call('PUT', `${base()}/launch`, { address: { kind: 'sawiha' } })).body).toEqual({ launch: null });
    const other = w.fx.login(ACCOUNT_B);
    expect((await w.call('GET', `${base()}/launch`, undefined, undefined, other)).status).toBe(404);
    expect((await w.call('PUT', `${base()}/launch`, {}, undefined, other)).status).toBe(404);
  });
});

describe('the page may frame its preview', () => {
  it('names any host below the stores domain, with the scheme and the port, and nothing else', () => {
    expect(previewFrameSource({ scheme: 'http', platformDomain: 'arabfy.localhost', storesDomain: 'stores.localhost', port: 4000 })).toBe('http://*.stores.localhost:4000');
    expect(previewFrameSource({ scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test' })).toBe('https://*.stores.test');
    expect(previewFrameSource({ scheme: 'https', platformDomain: 'arabfy.test', storesDomain: 'stores.test', port: 443 })).toBe('https://*.stores.test');
  });
});
