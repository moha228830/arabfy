// The publish and rollback use cases against Postgres (spec 11.4): one
// transaction under a lock on the store's theme state, the old version
// superseded and the new one published, with the b2/b3/b6 re-check passed in
// as a function. The database's own refusals are tested in publish.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateProblem } from '../../src/modules/themes/domain/gate-types.ts';
import {
  createThemePublisher,
  type Recheck,
  type RecheckResult,
  type RecheckTarget,
  type ThemePublisher,
} from '../../src/modules/themes/application/publish.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { seedStore, seedVersion, statusOf, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let seen: RecheckTarget[];
let verdict: RecheckResult;
let publisher: ThemePublisher;

const problem: GateProblem = { code: 'b3.tag_not_allowed', file: 'sections/x.liquid', message: { ar: 'وسم', en: 'tag' } };

const recheck: Recheck = (target) => {
  seen.push(target);
  return Promise.resolve(verdict);
};

beforeAll(async () => {
  td = await createTestDatabase();
  publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck });
});

afterAll(async () => {
  await td.drop();
});

async function fresh(name: string): Promise<SeededStore> {
  seen = [];
  verdict = { passed: true };
  return seedStore(td, name);
}

describe('publishing', () => {
  it('publishes a passed version and re-checks it first', async () => {
    const s = await fresh('pub-one');
    const v = await seedVersion(td, s.id, { final: 'passed' });
    expect(await publisher.publish(s.id, v)).toEqual({ ok: true, versionId: v, supersededId: undefined, alreadyPublished: false });
    expect(await statusOf(td, s.id, v)).toBe('published');
    expect(seen).toEqual([{ storeId: s.id, versionId: v, contractVersion: 1 }]);
  });

  it('supersedes the version that was published, in the same step', async () => {
    const s = await fresh('pub-two');
    const first = await seedVersion(td, s.id, { final: 'published' });
    const second = await seedVersion(td, s.id, { final: 'passed', parentId: first });
    const result = await publisher.publish(s.id, second);
    expect(result).toEqual({ ok: true, versionId: second, supersededId: first, alreadyPublished: false });
    expect(await statusOf(td, s.id, first)).toBe('superseded');
    expect(await statusOf(td, s.id, second)).toBe('published');
  });

  it('refuses a draft, a failed version and an unknown one, and changes nothing', async () => {
    const s = await fresh('pub-bad');
    const live = await seedVersion(td, s.id, { final: 'published' });
    const draft = await seedVersion(td, s.id);
    const failed = await seedVersion(td, s.id, { final: 'failed' });
    expect(await publisher.publish(s.id, draft)).toEqual({ ok: false, reason: 'not_publishable', status: 'draft' });
    expect(await publisher.publish(s.id, failed)).toEqual({ ok: false, reason: 'not_publishable', status: 'failed' });
    expect(await publisher.publish(s.id, '00000000-0000-7000-8000-000000000000')).toEqual({ ok: false, reason: 'not_found' });
    expect(await statusOf(td, s.id, live)).toBe('published');
    expect(seen).toEqual([]);
  });

  it("does not see another store's version", async () => {
    const mine = await fresh('pub-mine');
    const theirs = await seedStore(td, 'pub-theirs');
    const v = await seedVersion(td, theirs.id, { final: 'passed' });
    expect(await publisher.publish(mine.id, v)).toEqual({ ok: false, reason: 'not_found' });
    expect(await statusOf(td, theirs.id, v)).toBe('passed');
  });

  it('a failed re-check refuses with its problems and leaves everything as it was', async () => {
    const s = await fresh('pub-recheck');
    const live = await seedVersion(td, s.id, { final: 'published' });
    const next = await seedVersion(td, s.id, { final: 'passed' });
    verdict = { passed: false, problems: [problem] };
    expect(await publisher.publish(s.id, next)).toEqual({ ok: false, reason: 'recheck_failed', problems: [problem] });
    expect(await statusOf(td, s.id, live)).toBe('published');
    expect(await statusOf(td, s.id, next)).toBe('passed');
  });

  it('publishing the version that is already published is a no-op and needs no re-check', async () => {
    const s = await fresh('pub-again');
    const v = await seedVersion(td, s.id, { final: 'published' });
    expect(await publisher.publish(s.id, v)).toEqual({ ok: true, versionId: v, supersededId: undefined, alreadyPublished: true });
    expect(seen).toEqual([]);
  });

  it('a re-check that throws publishes nothing', async () => {
    const s = await fresh('pub-throw');
    const v = await seedVersion(td, s.id, { final: 'passed' });
    const failing = createThemePublisher({
      store: createPostgresPublishStore(td.db),
      recheck: () => Promise.reject(new Error('worker down')),
    });
    await expect(failing.publish(s.id, v)).rejects.toThrow('worker down');
    expect(await statusOf(td, s.id, v)).toBe('passed');
  });
});

describe('THM-12 in miniature: concurrent publishes leave exactly one published version', () => {
  it('two at once in one store', async () => {
    const s = await fresh('pub-race');
    const live = await seedVersion(td, s.id, { final: 'published' });
    const x = await seedVersion(td, s.id, { final: 'passed' });
    const y = await seedVersion(td, s.id, { final: 'passed' });
    const [rx, ry] = await Promise.all([publisher.publish(s.id, x), publisher.publish(s.id, y)]);
    expect(rx.ok).toBe(true);
    expect(ry.ok).toBe(true);
    const rows = await td.admin.query<{ id: string; status: string }>('SELECT id, status FROM theme_versions WHERE store_id = $1', [s.id]);
    const published = rows.rows.filter((r) => r.status === 'published');
    expect(published).toHaveLength(1);
    expect(rows.rows.filter((r) => r.status === 'superseded').map((r) => r.id).toSorted()).toEqual(
      [live, x, y].filter((id) => id !== published[0]?.id).toSorted(),
    );
  });

  it('the same version twice at once', async () => {
    const s = await fresh('pub-twice');
    const v = await seedVersion(td, s.id, { final: 'passed' });
    const results = await Promise.all([publisher.publish(s.id, v), publisher.publish(s.id, v)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(await statusOf(td, s.id, v)).toBe('published');
  });

  it('a first publish racing in a store that has no theme state yet', async () => {
    const s = await fresh('pub-first');
    const x = await seedVersion(td, s.id, { final: 'passed' });
    const y = await seedVersion(td, s.id, { final: 'passed' });
    await Promise.all([publisher.publish(s.id, x), publisher.publish(s.id, y)]);
    const r = await td.admin.query('SELECT 1 FROM theme_versions WHERE store_id = $1 AND status = $2', [s.id, 'published']);
    expect(r.rowCount).toBe(1);
  });
});

describe('rollback', () => {
  it('republishes a superseded version and supersedes the current one (THM-7, data side)', async () => {
    const s = await fresh('rb-one');
    const first = await seedVersion(td, s.id, { final: 'published' });
    const second = await seedVersion(td, s.id, { final: 'passed' });
    await publisher.publish(s.id, second);
    expect(await statusOf(td, s.id, first)).toBe('superseded');
    seen = [];
    expect(await publisher.rollback(s.id, first)).toEqual({ ok: true, versionId: first, supersededId: second, alreadyPublished: false });
    expect(await statusOf(td, s.id, first)).toBe('published');
    expect(await statusOf(td, s.id, second)).toBe('superseded');
    expect(seen).toEqual([{ storeId: s.id, versionId: first, contractVersion: 1 }]);
  });

  it('only a superseded version can be rolled back to', async () => {
    const s = await fresh('rb-bad');
    const live = await seedVersion(td, s.id, { final: 'published' });
    const passed = await seedVersion(td, s.id, { final: 'passed' });
    expect(await publisher.rollback(s.id, live)).toEqual({ ok: false, reason: 'not_publishable', status: 'published' });
    expect(await publisher.rollback(s.id, passed)).toEqual({ ok: false, reason: 'not_publishable', status: 'passed' });
  });

  it('a version that no longer passes the re-check is refused with the reason (THM-11, data side)', async () => {
    const s = await fresh('rb-recheck');
    const old = await seedVersion(td, s.id, { final: 'superseded' });
    const live = await seedVersion(td, s.id, { final: 'published' });
    verdict = { passed: false, problems: [problem] };
    expect(await publisher.rollback(s.id, old)).toEqual({ ok: false, reason: 'recheck_failed', problems: [problem] });
    expect(await statusOf(td, s.id, old)).toBe('superseded');
    expect(await statusOf(td, s.id, live)).toBe('published');
  });

  it('a store with nothing published takes a rollback target as the published one', async () => {
    const s = await fresh('rb-none');
    const old = await seedVersion(td, s.id, { final: 'superseded' });
    expect(await publisher.rollback(s.id, old)).toEqual({ ok: true, versionId: old, supersededId: undefined, alreadyPublished: false });
  });
});
