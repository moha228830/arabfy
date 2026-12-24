// DSN-11 (spec 11.8): while a build job runs, the preview address shows the newest snapshot of the workshop's theme
// within 10 seconds of its change, with the bar «يُبنى الآن» and without «نشر»; no theme_versions row is written for it;
// a snapshot that cannot render does not replace the one that could; and when the job ends the snapshot is cleared and
// the preview is the draft head again. Real Postgres, the real gate and renderer; the workshop is a map, the engine a script.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LIVE_PREVIEW_MS } from '../../src/studio-runtime.ts';
import { drivenEngine, latch, layoutWith, providerOf, scriptedWorkshop, startLiveRig, THEME_ROOT, until, type LiveRig } from './live-preview-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let rig: LiveRig;
beforeAll(async () => {
  rig = await startLiveRig();
});
afterAll(async () => {
  await rig.close();
});

const versionRows = async (storeId: string): Promise<number> => Number((await rig.kit.h.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions WHERE store_id = $1', [storeId])).rows[0]?.n);

describe('the live preview of a running build', () => {
  it('pulls at most every 8 seconds, as the contract says', () => {
    expect(LIVE_PREVIEW_MS).toBeLessThanOrEqual(8000);
  });

  it('shows the newest snapshot as «يُبنى الآن» with no publish, keeps the last good one over a broken one, and returns to the draft head when the job ends', async () => {
    const store = await rig.store('live-a', 'v0');
    const { token } = await rig.h.previews.create({ storeId: store.id, versionId: store.versionId ?? '' });
    const page = async (): Promise<string> => (await rig.h.get(store.host(token), '/')).body;
    const rows = await versionRows(store.id);

    const workshop = scriptedWorkshop();
    const toBroken = latch();
    const toSecond = latch();
    const finish = latch();
    const shownFirst = latch();
    const engine = drivenEngine(async ({ workshop: ws }) => {
      await ws.writeFile(`${THEME_ROOT}/layout/theme.liquid`, await layoutWith('snap-one'));
      await shownFirst.open;
      await toBroken.open;
      await ws.writeFile(`${THEME_ROOT}/layout/theme.liquid`, `${await layoutWith('snap-broken')}{% if %}`);
      await toSecond.open;
      await ws.writeFile(`${THEME_ROOT}/layout/theme.liquid`, await layoutWith('snap-two'));
      await finish.open;
      return undefined;
    });
    const runner = rig.kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: rig.live, intervalMs: 150 } });
    const { job } = await rig.kit.claimed(store.id);
    const run = runner.run({ storeId: store.id, jobId: job.id });

    // Before the engine changed anything the merchant sees the draft head, not a snapshot.
    expect(await page()).toContain('data-version="v0"');

    // The first snapshot: the bar says it is being built, and offers neither «نشر» nor «تجاهل».
    const first = await until(async () => {
      const body = await page();
      return body.includes('data-version="snap-one"') ? body : undefined;
    }, 10_000);
    expect(first).toContain('يُبنى الآن');
    expect(first).not.toContain('confirm=publish');
    expect(first).not.toContain('confirm=discard');
    expect(await versionRows(store.id)).toBe(rows);
    shownFirst.release();

    // A snapshot that cannot be drawn does not replace the one that could.
    toBroken.release();
    await until(async () => ((await rig.live.entry(store.id))?.current.files['layout/theme.liquid']?.includes('snap-broken') === true ? true : undefined), 10_000);
    const kept = await page();
    expect(kept).toContain('data-version="snap-one"');
    expect(kept).not.toContain('snap-broken');
    expect(kept).toContain('يُبنى الآن');

    // The next one that can be drawn replaces it.
    toSecond.release();
    const second = await until(async () => {
      const body = await page();
      return body.includes('data-version="snap-two"') ? body : undefined;
    }, 10_000);
    expect(second).toContain('يُبنى الآن');
    expect(await versionRows(store.id)).toBe(rows);

    // The job ends: the snapshot is gone and the address shows the draft head as before.
    finish.release();
    const result = await run;
    expect(result.outcome).toBe('succeeded');
    expect(await rig.live.entry(store.id)).toBeUndefined();
    const after = await page();
    expect(after).toContain('data-version="v0"');
    expect(after).not.toContain('يُبنى الآن');
    expect(after).toContain('confirm=publish');
  });

  it('shows a first build, which has no version to name, on the address the build itself is given', async () => {
    const store = await rig.store('live-b');
    const workshop = scriptedWorkshop('ws-first');
    const written = latch();
    const finish = latch();
    const engine = drivenEngine(async ({ workshop: ws }) => {
      await ws.writeFile(`${THEME_ROOT}/layout/theme.liquid`, await layoutWith('first-build'));
      written.release();
      await finish.open;
      return { kind: 'failed', cause: 'engine', retryable: false, message: 'stop here' };
    });
    const runner = rig.kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: rig.live, intervalMs: 150 } });
    const { job } = await rig.kit.claimed(store.id);
    const run = runner.run({ storeId: store.id, jobId: job.id });
    await written.open;
    const entry = await until(async () => await rig.live.entry(store.id), 10_000);
    const shown = await until(async () => {
      const response = await rig.h.get(store.host(entry.token), '/');
      return response.body.includes('data-version="first-build"') ? response.body : undefined;
    }, 10_000);
    expect(shown).toContain('يُبنى الآن');
    finish.release();
    await run;
    // The build ended without a version: the address of the build is no address any more.
    expect(await rig.live.entry(store.id)).toBeUndefined();
    expect((await rig.h.get(store.host(entry.token), '/')).statusCode).toBe(404);
  });
});
