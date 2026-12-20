// THM-7 (spec 11.4): rolling back to an earlier version restores the store
// exactly as it was: the same files, the same settings, the same pages. The
// publisher, the database and the storefront are the real ones; the page cache
// is on, so a rollback that did not move the revision would show the newer
// theme from the cache.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThemePublisher, type ThemePublisher } from '../../src/modules/themes/application/publish.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { seedCollection, seedPage, seedProduct, seedVersion, statusOf } from './db-seed.ts';
import { revisionOf } from './revision-kit.ts';
import { baseThemeFiles, markedThemeFiles, startHarness, storeHost, type Harness } from './storefront-kit.ts';

const PATHS = ['/', '/products/oud', '/collections/perfumes', '/pages/about', '/cart', '/no-such-page'] as const;

let h: Harness;
let publisher: ThemePublisher;
let storeId: string;
let first: string;
let host: string;

interface Snapshot {
  readonly pages: ReadonlyMap<string, { readonly status: number; readonly body: string }>;
  readonly files: ReadonlyMap<string, string>;
  readonly row: unknown;
}

async function pagesNow(): Promise<Snapshot['pages']> {
  const pages = new Map<string, { status: number; body: string }>();
  for (const path of PATHS) {
    const res = await h.get(host, path);
    pages.set(path, { status: res.statusCode, body: res.body });
  }
  return pages;
}

async function filesOf(versionId: string): Promise<Snapshot['files']> {
  const r = await h.td.admin.query<{ path: string; content: string; sha256: string }>(
    'SELECT path, content, sha256 FROM theme_files WHERE store_id = $1 AND version_id = $2 ORDER BY path',
    [storeId, versionId],
  );
  return new Map(r.rows.map((row) => [row.path, `${row.sha256}:${row.content}`]));
}

async function rowOf(versionId: string): Promise<unknown> {
  const r = await h.td.admin.query(
    'SELECT id, parent_id, contract_version, gate_result, created_at FROM theme_versions WHERE store_id = $1 AND id = $2',
    [storeId, versionId],
  );
  return r.rows[0];
}

async function publishedIds(): Promise<string[]> {
  const r = await h.td.admin.query<{ id: string }>("SELECT id FROM theme_versions WHERE store_id = $1 AND status = 'published'", [storeId]);
  return r.rows.map((row) => row.id);
}

beforeAll(async () => {
  h = await startHarness({ pageCacheBytes: 8 * 1024 * 1024 });
  const shop = await h.seedLiveStore('rollback-shop', { files: await markedThemeFiles('first') });
  storeId = shop.id;
  first = shop.versionId;
  host = storeHost('rollback-shop');
  const oud = await seedProduct(h.td, storeId, { handle: 'oud', titleEn: 'Genuine Oud', variants: [{ price: 12_500 }] });
  await seedCollection(h.td, storeId, { handle: 'perfumes', productIds: [oud.id] });
  await seedPage(h.td, storeId, { handle: 'about' });
  publisher = createThemePublisher({ store: createPostgresPublishStore(h.td.db), recheck: () => Promise.resolve({ passed: true }) });
});

afterAll(async () => {
  await h.close();
});

/** A second theme version that differs in its markup, its settings and a section. */
async function secondFiles(): Promise<Record<string, string>> {
  const files = { ...(await markedThemeFiles('second')) };
  const settings = files['config/settings_data.json'] ?? '';
  files['config/settings_data.json'] = settings.replace('#5b2a3c', '#0a6b3d');
  files['assets/theme.css'] = `${files['assets/theme.css'] ?? ''}\n/* second */`;
  return files;
}

describe('THM-7: a rollback restores the store as it was', () => {
  it('gives back the same files, the same settings and the same pages, byte for byte', async () => {
    const pagesBefore = await pagesNow();
    const filesBefore = await filesOf(first);
    const rowBefore = await rowOf(first);
    expect(pagesBefore.get('/')?.body).toContain('data-version="first"');
    expect(pagesBefore.get('/products/oud')?.status).toBe(200);
    expect(pagesBefore.get('/no-such-page')?.status).toBe(404);

    const second = await seedVersion(h.td, storeId, { final: 'passed', parentId: first, files: await secondFiles() });
    expect(await publisher.publish(storeId, second)).toMatchObject({ ok: true, supersededId: first });
    const pagesSecond = await pagesNow();
    expect(pagesSecond.get('/')?.body).toContain('data-version="second"');
    expect(pagesSecond.get('/')?.body).toContain('#0a6b3d');
    expect(pagesSecond.get('/')?.body).not.toBe(pagesBefore.get('/')?.body);

    const revision = await revisionOf(h.td, storeId);
    expect(await publisher.rollback(storeId, first)).toEqual({ ok: true, versionId: first, supersededId: second, alreadyPublished: false });
    expect(await revisionOf(h.td, storeId)).toBeGreaterThan(revision);

    // The files and the version's own record are what they were.
    expect(await filesOf(first)).toEqual(filesBefore);
    expect(await rowOf(first)).toEqual(rowBefore);
    expect(await publishedIds()).toEqual([first]);
    expect(await statusOf(h.td, storeId, second)).toBe('superseded');

    // And so is every page, even though the newer theme's pages were just in the cache.
    const pagesAfter = await pagesNow();
    for (const path of PATHS) expect(pagesAfter.get(path), path).toEqual(pagesBefore.get(path));
    expect(pagesAfter.get('/')?.body).toContain('#5b2a3c');
    expect(pagesAfter.get('/')?.body).not.toContain('#0a6b3d');
  });

  it('can go forward and back again, and every trip lands on the same pages', async () => {
    const original = await pagesNow();
    const versions = await h.td.admin.query<{ id: string }>("SELECT id FROM theme_versions WHERE store_id = $1 AND id <> $2 AND status = 'superseded'", [storeId, first]);
    const other = versions.rows[0]?.id ?? '';
    expect(other).not.toBe('');
    const there = await publisher.rollback(storeId, other);
    expect(there.ok).toBe(true);
    const otherPages = await pagesNow();
    expect(otherPages.get('/')?.body).toContain('data-version="second"');
    for (let trip = 0; trip < 3; trip += 1) {
      expect((await publisher.rollback(storeId, first)).ok).toBe(true);
      expect(await pagesNow()).toEqual(original);
      expect((await publisher.rollback(storeId, other)).ok).toBe(true);
      expect(await pagesNow()).toEqual(otherPages);
    }
    expect((await publisher.rollback(storeId, first)).ok).toBe(true);
    expect(await publishedIds()).toEqual([first]);
  });

  it('a version that was never published cannot be rolled back to, and the store keeps what it serves', async () => {
    const files = await baseThemeFiles();
    const spare = await seedVersion(h.td, storeId, { final: 'passed', files });
    const before = await pagesNow();
    expect(await publisher.rollback(storeId, spare)).toEqual({ ok: false, reason: 'not_publishable', status: 'passed' });
    expect(await pagesNow()).toEqual(before);
    expect(await publishedIds()).toEqual([first]);
  });
});
