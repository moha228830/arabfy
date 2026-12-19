// A theme version never changes, so a worker that has parsed it must not be
// sent its files again (spec 11.6, m1 perf round 2). The pool keeps track of
// which versions each worker holds and sends the files only on a miss; a
// worker asked about a version it does not have says so, and is sent them.
import { afterEach, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { EngineCache } from '../../src/modules/themes/infra/render/render-theme.ts';
import { newCounters, renderRequest, themeWithSection } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const LOOP = '{% for i in (1..10000000) %}{% endfor %}';

let pool: RenderPool | undefined;

async function start(options: { size?: number; engineCacheSize?: number; renderTimeoutMs?: number } = {}): Promise<RenderPool> {
  const created = createRenderPool({
    size: options.size ?? 1,
    dataModule: FAKE,
    workerExtra: { counters: newCounters() },
    liquidLimits: { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 },
    ...(options.engineCacheSize === undefined ? {} : { engineCacheSize: options.engineCacheSize }),
    ...(options.renderTimeoutMs === undefined ? {} : { renderTimeoutMs: options.renderTimeoutMs }),
  });
  pool = created;
  await created.ready();
  return created;
}

afterEach(async () => {
  await pool?.close();
  pool = undefined;
});

const html = (result: Awaited<ReturnType<RenderPool['render']>>): string => (result.ok ? result.html : `FAILED ${JSON.stringify(result.failure)}`);

describe('files travel to a worker once per version', () => {
  it('the second render of a version sends no files and renders the same page', async () => {
    const p = await start();
    const files = themeWithSection('page of one');
    const first = await p.render(renderRequest(files, { themeVersionId: 'v1' }));
    const second = await p.render(renderRequest(files, { themeVersionId: 'v1' }));
    expect(html(second)).toBe(html(first));
    expect(html(second)).toContain('page of one');
    expect(p.stats()).toMatchObject({ filesSent: 1, filesSkipped: 1 });
  });

  it('a new version renders its own files, and the old one still renders its own', async () => {
    const p = await start();
    const one = themeWithSection('this is one');
    const two = themeWithSection('this is two');
    for (let round = 0; round < 3; round += 1) {
      expect(html(await p.render(renderRequest(one, { themeVersionId: 'v1' })))).toContain('this is one');
      expect(html(await p.render(renderRequest(two, { themeVersionId: 'v2' })))).toContain('this is two');
    }
    // Each version crossed once; the other four renders crossed nothing.
    expect(p.stats()).toMatchObject({ filesSent: 2, filesSkipped: 4 });
  });

  it('the same id with different files is a different theme: its files are sent and rendered', async () => {
    const p = await start();
    expect(html(await p.render(renderRequest(themeWithSection('before'), { themeVersionId: 'same' })))).toContain('before');
    expect(html(await p.render(renderRequest(themeWithSection('after'), { themeVersionId: 'same' })))).toContain('after');
    expect(p.stats()).toMatchObject({ filesSent: 2, filesSkipped: 0 });
  });

  it('a version the worker evicted is sent again, and renders its own files', async () => {
    const p = await start({ engineCacheSize: 2 });
    const themes = ['a', 'b', 'c'].map((name) => ({ id: `ev_${name}`, files: themeWithSection(`theme ${name}`) }));
    for (const t of themes) expect(html(await p.render(renderRequest(t.files, { themeVersionId: t.id })))).toContain(`theme ${t.id.slice(-1)}`);
    // a was pushed out by c; asking for it again must not render b or c, and must not fail.
    const again = themes[0];
    if (again === undefined) throw new Error('unreachable');
    expect(html(await p.render(renderRequest(again.files, { themeVersionId: again.id })))).toContain('theme a');
    expect(p.stats().filesSent).toBe(4);
  });

  it('a replaced worker starts empty: after a kill the version is sent again and still renders', async () => {
    const p = await start({ renderTimeoutMs: 200 });
    const files = themeWithSection('survivor');
    expect(html(await p.render(renderRequest(files, { themeVersionId: 'v1' })))).toContain('survivor');
    const killed = await p.render(renderRequest(themeWithSection(LOOP), { themeVersionId: 'loop' }));
    expect(killed).toMatchObject({ ok: false, failure: { kind: 'timeout' } });
    await p.ready();
    const sentBefore = p.stats().filesSent;
    expect(html(await p.render(renderRequest(files, { themeVersionId: 'v1' })))).toContain('survivor');
    expect(p.stats().filesSent).toBe(sentBefore + 1);
    expect(html(await p.render(renderRequest(files, { themeVersionId: 'v1' })))).toContain('survivor');
    expect(p.stats().filesSent).toBe(sentBefore + 1);
  });

  it('with several workers a version is held by each at most once, and a worker that has it is preferred', async () => {
    const p = await start({ size: 3 });
    const files = themeWithSection('shared');
    for (let i = 0; i < 12; i += 1) expect(html(await p.render(renderRequest(files, { themeVersionId: 'v1' })))).toContain('shared');
    // Renders ran one after another: the worker that parsed it first is idle each time and holds it.
    expect(p.stats().filesSent).toBe(1);
  });
});

describe('a worker that does not hold a version says so', () => {
  it('EngineCache.has is false for an unknown id and true after files were given', () => {
    const cache = new EngineCache(4);
    const files = themeWithSection('x');
    expect(cache.find('unknown')).toBeUndefined();
    const request = renderRequest(files, { themeVersionId: 'known' });
    const engine = cache.get(request);
    expect(cache.find('known')).toBe(engine);
  });
});

describe('the worker side of the protocol', () => {
  it('a render without files for a version the worker does not hold is answered need_files, before any data is opened', async () => {
    const { Worker } = await import('node:worker_threads');
    const worker = new Worker(new URL('../../src/modules/themes/infra/render/worker.ts', import.meta.url), {
      workerData: {
        config: { dataModule: String(FAKE), limits: { renderLimit: Infinity, memoryLimit: Infinity, parseLimit: 1_000_000 }, engineCacheSize: 2 },
        extra: { counters: newCounters() },
      },
    });
    try {
      const next = (): Promise<unknown> => new Promise((resolve) => worker.once('message', resolve));
      expect(await next()).toEqual({ type: 'ready' });
      const { files: _files, ...withoutFiles } = renderRequest(themeWithSection('x'), { themeVersionId: 'never-sent' });
      const answer = next();
      // The empty transfer list is for the worker API; this is not a window message.
      worker.postMessage({ type: 'render', id: 7, request: withoutFiles }, []);
      expect(await answer).toEqual({ type: 'need_files', id: 7 });
    } finally {
      await worker.terminate();
    }
  });

  it('the pool and the worker agree on what is held: a bounded cache never needs files asked back', async () => {
    const p = await start({ engineCacheSize: 2 });
    const themes = ['a', 'b', 'c', 'a', 'c', 'b', 'a'].map((name) => ({ id: `agree_${name}`, files: themeWithSection(`theme ${name}`) }));
    const byId = new Map(themes.map((t) => [t.id, t.files]));
    for (const t of themes) {
      const files = byId.get(t.id);
      if (files === undefined) throw new Error('unreachable');
      expect(html(await p.render(renderRequest(files, { themeVersionId: t.id })))).toContain(`theme ${t.id.slice(-1)}`);
    }
    expect(p.stats().filesRequested).toBe(0);
  });
});
