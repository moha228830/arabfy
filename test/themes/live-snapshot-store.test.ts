// SCL-7 (spec 18.1): live preview snapshots live in a table, so the build on one instance and the preview from another
// work. Two stores of snapshots over ONE database stand for two application instances: nothing is shared between them
// but the table.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresLiveSnapshots } from '../../src/modules/themes/infra/postgres-live-snapshots.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedStore } from './db-seed.ts';

let td: TestDatabase;

beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});

const bytes = (...values: number[]) => new Uint8Array(values);
const build = (storeId: string, jobId: string, css: string, extra: { binaries?: Record<string, Uint8Array> } = {}) => ({
  storeId,
  jobId,
  forVersions: ['v-1'],
  files: { 'assets/theme.css': css },
  binaries: extra.binaries ?? {},
});

async function twoInstances(ttlMs = 60_000) {
  return { a: createPostgresLiveSnapshots({ db: td.db, ttlMs }), b: createPostgresLiveSnapshots({ db: td.db, ttlMs }) };
}

describe('SCL-7: a build on one instance and the preview from another', () => {
  it('shows the other instance the snapshot, its pictures, its token and the versions it was made for', async () => {
    const { a, b } = await twoInstances();
    const { id: storeId } = await seedStore(td, 'live-two');
    await a.put(build(storeId, 'job-1', 'body{}', { binaries: { 'assets/hero.png': bytes(0, 1, 254, 255) } }));
    const seen = await b.entry(storeId);
    expect(seen).toMatchObject({ storeId, jobId: 'job-1', current: { files: { 'assets/theme.css': 'body{}' } } });
    expect([...(seen?.forVersions ?? [])]).toEqual(['v-1']);
    expect(seen?.token).toMatch(/^[0-9a-f]{20}$/);
    expect(Array.from(seen?.current.binaries['assets/hero.png'] ?? [])).toEqual([0, 1, 254, 255]);
  });

  it('never shows the other instance an older entry than the row: a new snapshot moves seq, and the same files do not', async () => {
    const { a, b } = await twoInstances();
    const { id: storeId } = await seedStore(td, 'live-seq');
    await a.put(build(storeId, 'job-1', 'one'));
    const first = await b.entry(storeId);
    await a.put(build(storeId, 'job-1', 'one'));
    expect((await b.entry(storeId))?.seq).toBe(first?.seq);
    await a.put(build(storeId, 'job-1', 'two'));
    const second = await b.entry(storeId);
    expect(second?.current.files['assets/theme.css']).toBe('two');
    expect(second?.token).toBe(first?.token);
    expect(second?.seq).toBeGreaterThan(first?.seq ?? Infinity);
    const other = await seedStore(td, 'live-seq-other');
    await a.put(build(other.id, 'job-9', 'x'));
    expect((await b.entry(other.id))?.seq).toBeGreaterThan(second?.seq ?? Infinity);
  });

  it('keeps the last snapshot that rendered, marked by either instance, and replaces it only by a rendered one', async () => {
    const { a, b } = await twoInstances();
    const { id: storeId } = await seedStore(td, 'live-good');
    await a.put(build(storeId, 'job-1', 'one'));
    const one = await a.entry(storeId);
    expect(one?.lastGood).toBeUndefined();
    await b.markRendered(storeId, one?.current.id ?? '');
    await a.put(build(storeId, 'job-1', 'two'));
    const two = await b.entry(storeId);
    expect(two?.lastGood?.files['assets/theme.css']).toBe('one');
    expect(two?.current.files['assets/theme.css']).toBe('two');
    await b.markRendered(storeId, 'not-the-current-snapshot');
    expect((await a.entry(storeId))?.lastGood?.id).toBe(one?.current.id);
  });

  it('drops only the entry of the job that ended', async () => {
    const { a, b } = await twoInstances();
    const { id: storeId } = await seedStore(td, 'live-clear');
    await a.put(build(storeId, 'job-1', 'one'));
    await b.clear(storeId, 'another-job');
    expect(await a.entry(storeId)).toBeDefined();
    await b.clear(storeId, 'job-1');
    expect(await a.entry(storeId)).toBeUndefined();
  });

  it('gives a new job its own token and drops what the old job showed', async () => {
    const { a } = await twoInstances();
    const { id: storeId } = await seedStore(td, 'live-jobs');
    await a.put(build(storeId, 'job-1', 'one'));
    const old = await a.entry(storeId);
    await a.put(build(storeId, 'job-2', 'two'));
    const next = await a.entry(storeId);
    expect(next?.jobId).toBe('job-2');
    expect(next?.token).not.toBe(old?.token);
    expect(next?.lastGood).toBeUndefined();
  });
});

describe('SCL-7: one store never sees another store’s preview', () => {
  it('answers a store only with its own entry, and the database itself refuses the rest', async () => {
    const { a, b } = await twoInstances();
    const mine = await seedStore(td, 'live-mine');
    const theirs = await seedStore(td, 'live-theirs');
    await a.put(build(mine.id, 'job-mine', 'mine'));
    expect(await b.entry(theirs.id)).toBeUndefined();
    await a.put(build(theirs.id, 'job-theirs', 'theirs'));
    expect((await b.entry(mine.id))?.current.files['assets/theme.css']).toBe('mine');
    expect((await b.entry(theirs.id))?.current.files['assets/theme.css']).toBe('theirs');
    const seen = await td.db.withStore(mine.id, (tx) => sql<{ job_id: string }>`SELECT job_id FROM live_snapshots`.execute(tx));
    expect(seen.rows).toEqual([{ job_id: 'job-mine' }]);
  });
});

const age = (storeId: string, seconds: number) => td.admin.query('UPDATE live_snapshots SET touched_at = now() - make_interval(secs => $2) WHERE store_id = $1', [storeId, seconds]);

describe('SCL-7: a snapshot falls away after its time to live', () => {
  it('is absent for every reader once nobody touched it for the ttl, and a touch keeps it', async () => {
    const { a, b } = await twoInstances(30_000);
    const { id: storeId } = await seedStore(td, 'live-ttl');
    await a.put(build(storeId, 'job-1', 'one'));
    await age(storeId, 29);
    await a.touch(storeId, 'job-1');
    await age(storeId, 29);
    expect(await b.entry(storeId)).toBeDefined();
    await age(storeId, 31);
    expect(await b.entry(storeId)).toBeUndefined();
    await a.touch(storeId, 'job-1');
    expect(await b.entry(storeId)).toBeUndefined();
  });

  it('is deleted by the sweep, and a snapshot that is still alive is not', async () => {
    const { a } = await twoInstances(30_000);
    const dead = await seedStore(td, 'live-sweep-dead');
    const alive = await seedStore(td, 'live-sweep-alive');
    await a.put(build(dead.id, 'job-1', 'one'));
    await a.put(build(alive.id, 'job-2', 'two'));
    await age(dead.id, 120);
    expect(await a.sweep()).toBeGreaterThanOrEqual(1);
    const left = await td.admin.query<{ store_id: string }>('SELECT store_id FROM live_snapshots WHERE store_id = ANY($1)', [[dead.id, alive.id]]);
    expect(left.rows.map((row) => row.store_id)).toEqual([alive.id]);
  });
});
