// DSN-12 (spec 11.8): the snapshot of a running build is shown only on the preview address of its own store: never on the
// published store address, never to another store; and it does not outlive its job, whether the job failed, was cancelled,
// lost its worker, or its worker died without a word.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresLiveSnapshots } from '../../src/modules/themes/infra/postgres-live-snapshots.ts';
import { drivenEngine, latch, layoutWith, providerOf, scriptedWorkshop, startLiveRig, THEME_ROOT, until, type LiveRig } from './live-preview-kit.ts';
import { markedThemeFiles, previewHost, startHarness, storeHost } from './storefront-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let rig: LiveRig;
beforeAll(async () => {
  rig = await startLiveRig();
});
afterAll(async () => {
  await rig.close();
});

type Started = { readonly store: Awaited<ReturnType<LiveRig['store']>>; readonly token: string; readonly run: Promise<unknown>; readonly stop: () => void; readonly jobId: string };

/** A job that wrote a marked layout and then waits for `stop`, with its snapshot showing. */
async function building(name: string, over: { readonly end?: 'finish' | 'fail' | 'wait'; readonly heartbeatMs?: number } = {}): Promise<Started> {
  const store = await rig.store(name, 'v0');
  const { token } = await rig.h.previews.create({ storeId: store.id, versionId: store.versionId ?? '' });
  const workshop = scriptedWorkshop(`ws-${name}`);
  const ended = latch();
  const engine = drivenEngine(async ({ workshop: ws, signal }) => {
    await ws.writeFile(`${THEME_ROOT}/layout/theme.liquid`, await layoutWith(`snap-${name}`));
    await Promise.race([ended.open, new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))]);
    return over.end === 'fail' ? { kind: 'failed', cause: 'engine', retryable: false, message: 'broke' } : signal.aborted ? { kind: 'failed', cause: 'cancelled', retryable: false, message: 'stopped' } : undefined;
  });
  const runner = rig.kit.runner(engine, { workshops: providerOf(workshop), livePreview: { sink: rig.live, intervalMs: 100 }, ...(over.heartbeatMs === undefined ? {} : { heartbeatMs: over.heartbeatMs }) });
  const { job } = await rig.kit.claimed(store.id);
  const run = runner.run({ storeId: store.id, jobId: job.id });
  await until(async () => ((await rig.live.entry(store.id)) === undefined ? undefined : true), 10_000);
  return { store, token, run, stop: () => ended.release(), jobId: job.id };
}

const shows = async (host: string, marker: string): Promise<boolean> => (await rig.h.get(host, '/')).body.includes(`data-version="${marker}"`);

describe('while a build shows its snapshot', () => {
  it('the published store address keeps showing the published version, and no address but the store\'s own preview shows the snapshot', async () => {
    const mine = await building('iso-a');
    const other = await rig.store('iso-b', 'other-v0');
    const otherToken = (await rig.h.previews.create({ storeId: other.id, versionId: other.versionId ?? '' })).token;
    const entry = await rig.live.entry(mine.store.id);
    expect(entry).toBeDefined();
    await until(async () => ((await shows(previewHost(mine.token, mine.store.subdomain), 'snap-iso-a')) ? true : undefined), 10_000);

    // The store's own address: the published version, no bar, and no file of the snapshot.
    const published = await rig.h.get(storeHost(mine.store.subdomain), '/');
    expect(published.body).toContain('data-version="v0"');
    expect(published.body).not.toContain('snap-iso-a');
    expect(published.body).not.toContain('يُبنى الآن');
    const snapshotAsset = `/assets/${entry?.current.id ?? ''}/theme.css`;
    expect((await rig.h.get(storeHost(mine.store.subdomain), snapshotAsset)).statusCode).toBe(404);

    // Another store: its own preview shows its own version; the first store's tokens, used on its host, are nothing.
    expect(await shows(previewHost(otherToken, other.subdomain), 'other-v0')).toBe(true);
    expect((await rig.h.get(previewHost(entry?.token ?? '', other.subdomain), '/')).statusCode).toBe(404);
    expect((await rig.h.get(previewHost(mine.token, other.subdomain), '/')).statusCode).toBe(404);
    expect((await rig.h.get(previewHost(otherToken, other.subdomain), snapshotAsset)).statusCode).toBe(404);

    // Its own preview's files of the snapshot are there, and only there.
    expect((await rig.h.get(previewHost(mine.token, mine.store.subdomain), snapshotAsset)).statusCode).toBe(200);

    mine.stop();
    await mine.run;
  });
});

/** The job is over: no entry, and the preview address is the draft head again. */
async function back(s: Started): Promise<void> {
  expect(await rig.live.entry(s.store.id)).toBeUndefined();
  expect(await shows(previewHost(s.token, s.store.subdomain), 'v0')).toBe(true);
  const page = (await rig.h.get(previewHost(s.token, s.store.subdomain), '/')).body;
  expect(page).not.toContain('يُبنى الآن');
}

describe('after the job', () => {

  it('a job that failed leaves no snapshot', async () => {
    const s = await building('iso-failed', { end: 'fail' });
    s.stop();
    expect(await s.run).toMatchObject({ outcome: 'failed' });
    await back(s);
  });

  it('a job that was cancelled leaves no snapshot', async () => {
    const s = await building('iso-cancelled');
    await rig.kit.h.jobs.cancel({ storeId: s.store.id, jobId: s.jobId });
    const stopped = await s.run;
    expect(stopped).toMatchObject({ outcome: 'stopped' });
    await back(s);
  });

  it('a job whose worker lost its lease leaves no snapshot', async () => {
    const s = await building('iso-lost');
    await rig.kit.h.td.admin.query("UPDATE build_jobs SET lease_owner = 'another-worker' WHERE store_id = $1 AND id = $2", [s.store.id, s.jobId]);
    expect(await s.run).toEqual({ outcome: 'stopped', why: 'lease_lost' });
    await back(s);
  });

  it('a worker that died without a word leaves a snapshot nobody keeps alive, and it is gone after the time to live', async () => {
    const live = createPostgresLiveSnapshots({ db: rig.kit.h.td.db, ttlMs: 30_000 });
    const age = (seconds: number) => rig.kit.h.td.admin.query('UPDATE live_snapshots SET touched_at = touched_at - make_interval(secs => $1)', [seconds]);
    const h = await startHarness({ database: rig.kit.h.td, live });
    try {
      const store = await rig.store('iso-crash', 'v0');
      const { token } = await h.previews.create({ storeId: store.id, versionId: store.versionId ?? '' });
      const files = await markedThemeFiles('snap-crash');
      await live.put({ storeId: store.id, jobId: 'job-that-died', forVersions: [store.versionId ?? ''], files, binaries: {} });
      expect((await h.get(store.host(token), '/')).body).toContain('data-version="snap-crash"');
      await age(29);
      await live.touch(store.id, 'job-that-died');
      await age(29);
      expect((await h.get(store.host(token), '/')).body).toContain('data-version="snap-crash"');
      await age(31);
      const page = (await h.get(store.host(token), '/')).body;
      expect(page).toContain('data-version="v0"');
      expect(page).not.toContain('يُبنى الآن');
      expect(await live.entry(store.id)).toBeUndefined();
    } finally {
      await h.close();
    }
  });
});
