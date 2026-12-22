// What the page is shown while a build runs and when it ends: the loading state it already knows
// how to draw (`status.busy` and the task list), the platform's verdict of the gate in place of the
// AI's own claim, and no engine internals in any field of /state.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, installAttachmentBody } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, field, NOW, objectsOf, URLS, type Reply } from './kit.ts';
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

async function started(request: string): Promise<string> {
  await w.call('POST', `${base()}/prompt`, { text: request });
  const job = w.studio.jobs[0];
  if (job === undefined) throw new Error('no job');
  return job.id;
}

async function tasksOf(): Promise<{ id: string; title: string; state: string }[]> {
  const state = (await w.call('GET', `${base()}/state`)).body;
  const run = field(field(state, 'generation'), 'run');
  return objectsOf(run, 'tasks').map((task) => ({ id: String(task['id']), title: String(task['title']), state: String(task['state']) }));
}

describe('the loading state the page reads', () => {
  it('is busy and shows a first task running from the moment the build is queued', async () => {
    await started('متجر ملابس');
    const state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(true);
    const tasks = await tasksOf();
    expect(tasks.map((task) => task.state)).toEqual(['running', 'pending', 'pending', 'pending']);
    expect(field(field(state, 'generation'), 'summary')).toMatchObject({ completed: 0, total: 4 });
  });

  it('moves through working, checking the design and done as the job does', async () => {
    const id = await started('متجر ملابس');
    w.studio.move(id, 'running', { kind: 'state', payload: { to: 'running', reason: 'claimed' } });
    expect((await tasksOf()).map((task) => task.state)).toEqual(['passed', 'running', 'pending', 'pending']);
    w.studio.move(id, 'gating');
    expect((await tasksOf()).map((task) => task.state)).toEqual(['passed', 'passed', 'running', 'pending']);
    w.studio.move(id, 'repairing');
    const repairing = await tasksOf();
    expect(repairing.some((task) => task.id === 'repair' && task.state === 'running')).toBe(true);
    w.studio.move(id, 'succeeded');
    const state = (await w.call('GET', `${base()}/state`)).body;
    expect(field(field(state, 'status'), 'busy')).toBe(false);
    expect(field(state, 'generation')).toBeUndefined();
  });

  it('keeps the task list after a failure, with the step that failed marked', async () => {
    const id = await started('متجر ملابس');
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: false, round: 0 } });
    w.studio.move(id, 'failed');
    const tasks = await tasksOf();
    expect(tasks.find((task) => task.id === 'check')?.state).toBe('failed');
  });

  it('names its tasks in the language of the request', async () => {
    await started('a clothing store');
    expect((await tasksOf()).map((task) => task.title)).toContain('Checking the design');
  });
});

describe('the verdict of the gate', () => {
  const CLAIM = 'اجتاز فحص البوابة ✓';

  it('tells a refused design as refused, with why, and never shows the AI\'s claim as the outcome', async () => {
    const id = await started('متجر ملابس');
    w.studio.move(id, 'running', { kind: 'step', payload: { text: CLAIM } });
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: false, round: 0 } });
    w.studio.move(id, 'gating', { kind: 'step', payload: { text: 'gate', gate: { reasons: [{ ar: 'وسم غير مسموح في sections/hero.liquid', en: 'A tag is not allowed' }] } } });
    w.studio.move(id, 'repairing', { kind: 'state', payload: { to: 'repairing', reason: 'gate_failed_repairable' } });
    w.studio.move(id, 'running', { kind: 'step', payload: { text: CLAIM } });
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: false, round: 1 } });
    w.studio.move(id, 'failed');
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.jobs[0] = { ...job, failureReason: 'design_rejected' };
    const texts = objectsOf((await w.call('GET', `${base()}/state`)).body, 'messages').map((message) => String(message['text']));
    expect(texts.join('\n')).not.toContain(CLAIM);
    expect(texts.filter((text) => text.startsWith('لم يجتز التصميم فحص المنصّة')).length).toBeGreaterThanOrEqual(2);
    expect(texts.join('\n')).toContain('وسم غير مسموح');
    expect(texts.at(-1)).toContain('لم يجتز');
  });

  it('says the design passed and the store is published, once the platform says so', async () => {
    const id = await started('متجر ملابس');
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: true, round: 0 } });
    const version = w.studio.addVersion({ status: 'published' });
    w.studio.move(id, 'succeeded');
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.jobs[0] = { ...job, resultThemeVersionId: version.id };
    const texts = objectsOf((await w.call('GET', `${base()}/state`)).body, 'messages').map((message) => String(message['text']));
    expect(texts).toContain('اجتاز التصميم فحص المنصّة، ونُشر متجرك.');
  });

  it('says a later build is a draft to preview and approve, not that it is live', async () => {
    w.studio.addVersion({ status: 'published' });
    const id = await started('غيّر اللون');
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: true, round: 0 } });
    const version = w.studio.addVersion({ status: 'passed' });
    w.studio.move(id, 'succeeded');
    const job = w.studio.jobs[0];
    if (job === undefined) throw new Error('no job');
    w.studio.jobs[0] = { ...job, resultThemeVersionId: version.id };
    const texts = objectsOf((await w.call('GET', `${base()}/state`)).body, 'messages').map((message) => String(message['text']));
    expect(texts).toContain('اجتاز التصميم فحص المنصّة، وهو جاهز للمعاينة، اضغط نشر ليراه زبائنك.');
    expect(texts.join('\n')).not.toContain('نُشر');
  });

  it('says it in English for a request written in English', async () => {
    const id = await started('a clothing store');
    w.studio.move(id, 'gating', { kind: 'gate_result', payload: { checker: 'theme_gate', passed: false, round: 0 } });
    const texts = objectsOf((await w.call('GET', `${base()}/state`)).body, 'messages').map((message) => String(message['text']));
    expect(texts).toContain('The design did not pass the platform\'s check.');
  });
});

const failedMoved = async (request: string): Promise<string[]> => {
  const id = await started(request);
  w.studio.move(id, 'failed');
  const job = w.studio.jobs[0];
  if (job === undefined) throw new Error('no job');
  w.studio.jobs[0] = { ...job, failureReason: 'draft_moved' };
  return objectsOf((await w.call('GET', `${base()}/state`)).body, 'messages').map((message) => String(message['text']));
};

describe('a build whose working draft moved meanwhile', () => {
  it('is told in Arabic as the draft having changed, with what to do next, not as a generic failure', async () => {
    const texts = await failedMoved('غيّر الألوان');
    expect(texts.at(-1)).toBe('تغيّرت مسودة التصميم أثناء البناء، فلم نكتب فوقها. أعد الطلب ليبني على آخر تعديل.');
  });

  it('is told in English for a request written in English', async () => {
    const texts = await failedMoved('change the colours');
    expect(texts.at(-1)).toBe('The design draft changed while the build ran, so nothing was overwritten. Send the request again so it builds on the latest edit.');
  });
});

describe('no engine internals in /state', () => {
  it('holds no command, path or tool id however the events were written', async () => {
    const id = await started('متجر ملابس');
    w.studio.move(id, 'running', { kind: 'step', payload: { tool: 'bash' } });
    w.studio.move(id, 'running', { kind: 'step', payload: { text: 'bash - cd /work/theme && find . -type f' } });
    w.studio.move(id, 'running', { kind: 'step', payload: { tool: 'mcp__arabfy__generate_images' } });
    w.studio.move(id, 'running', { kind: 'step', payload: { file: 'sections/hero.liquid' } });
    const { text } = await w.call('GET', `${base()}/state`);
    expect(text).not.toMatch(/bash|\/work|mcp__|find \./);
  });
});
