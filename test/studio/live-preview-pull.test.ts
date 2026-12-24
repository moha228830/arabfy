// What the live preview costs the run (spec 11.8): a quiet workshop costs one listing per beat and no copy of the theme,
// a change costs one pull, a workshop that cannot list by hash is listed by size, and a workshop that fails the pull
// costs the preview and never the build.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresLiveSnapshots } from '../../src/modules/themes/infra/postgres-live-snapshots.ts';
import type { ExecOptions, ExecResult, WorkshopEntry } from '../../src/modules/studio/domain/workshop.ts';
import { createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { ScriptedWorkshop } from '../support/workshop-double.ts';
import { drivenEngine, providerOf, THEME_ROOT, until } from '../themes/live-preview-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

class CountingWorkshop extends ScriptedWorkshop {
  reads = 0;
  listings = 0;
  hashFails = false;
  walkFails = false;
  override exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    if (argv[0] === 'find' && argv.includes('sha256sum')) {
      this.listings += 1;
      if (this.hashFails) return Promise.reject(new Error('no sha256sum here'));
    }
    return super.exec(argv, options);
  }
  override readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    this.reads += 1;
    return super.readFile(path, maxBytes);
  }
  override walk(root: string, maxEntries: number): Promise<readonly WorkshopEntry[]> {
    return this.walkFails ? Promise.reject(new Error('the listing broke')) : super.walk(root, maxEntries);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('the cost of the live preview', () => {
  it('lists a quiet workshop again and again but copies the theme once for one change', async () => {
    const storeId = await kit.store('live-cost');
    const workshop = new CountingWorkshop('ws-cost');
    const live = createPostgresLiveSnapshots({ db: kit.h.td.db });
    let before = { reads: 0, listings: 0 };
    let during = { reads: 0, listings: 0 };
    const engine = drivenEngine(async ({ workshop: ws }) => {
      await sleep(400);
      before = { reads: workshop.reads, listings: workshop.listings };
      await ws.writeFile(`${THEME_ROOT}/assets/theme.css`, 'body { color: red; }\n');
      await sleep(1500);
      during = { reads: workshop.reads, listings: workshop.listings };
      return undefined;
    });
    const { job } = await kit.claimed(storeId);
    await kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: live, intervalMs: 100 } }).run({ storeId, jobId: job.id });
    const theme = [...workshop.files.keys()].filter((path) => path.startsWith(`${THEME_ROOT}/`)).length;
    // Many listings, and one copy of the theme (every file read once) for the one change; none before it.
    expect(during.listings - before.listings).toBeGreaterThanOrEqual(5);
    expect(before.reads).toBe(0);
    expect(during.reads - before.reads).toBeLessThanOrEqual(theme);
    expect(during.reads - before.reads).toBeGreaterThan(0);
  });

  it('is told of a change by sizes when the workshop cannot hash', async () => {
    const storeId = await kit.store('live-sizes');
    const workshop = new CountingWorkshop('ws-sizes');
    workshop.hashFails = true;
    const live = createPostgresLiveSnapshots({ db: kit.h.td.db });
    let shown = false;
    const engine = drivenEngine(async ({ workshop: ws }) => {
      await sleep(300);
      await ws.writeFile(`${THEME_ROOT}/assets/theme.css`, 'body { color: blue; }\n');
      shown = await until(async () => (await live.entry(storeId))?.current.files['assets/theme.css']?.includes('blue'), 10_000);
      return undefined;
    });
    const { job } = await kit.claimed(storeId);
    await kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: live, intervalMs: 100 } }).run({ storeId, jobId: job.id });
    expect(shown).toBe(true);
  });

  it('never costs the build: a workshop whose listing and pull fail leaves the job succeeding and the failure in the log', async () => {
    const storeId = await kit.store('live-broken');
    const workshop = new CountingWorkshop('ws-broken');
    const live = createPostgresLiveSnapshots({ db: kit.h.td.db });
    const engine = drivenEngine(async ({ workshop: ws }) => {
      workshop.hashFails = true;
      workshop.walkFails = true;
      await ws.writeFile(`${THEME_ROOT}/assets/theme.css`, 'body { color: green; }\n');
      await sleep(700);
      workshop.hashFails = false;
      workshop.walkFails = false;
      return undefined;
    });
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: live, intervalMs: 100 } }).run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('succeeded');
    expect(await live.entry(storeId)).toBeUndefined();
    expect(kit.logs.some((line) => line.includes('runner.live_preview_failed'))).toBe(true);
  });
});
