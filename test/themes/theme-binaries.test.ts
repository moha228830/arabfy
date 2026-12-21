// The binary files of a version (spec 11.1): stored with it in theme_binaries, under the same rules as theme_files,
// and carried by every save. The database is real, so 0038's constraints and triggers judge what this writes.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateInput, GateTheme } from '../../src/modules/themes/application/gate/types.ts';
import { createThemeVersions, type ThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { LIMITS } from '../../src/modules/themes/domain/contract.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { GATE_PASSED, seedStore, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

let td: TestDatabase;
let seen: GateInput[] = [];
let versions: ThemeVersions;
let counter = 0;

const JPG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
const THEME: GateTheme = {
  files: { 'layout/theme.liquid': '{{ content_for_layout }}' },
  binaries: { 'assets/hero.jpg': { bytes: JPG.byteLength, sniff: 'jpeg' } },
  binaryContents: { 'assets/hero.jpg': JPG },
  symlinks: [],
  extraTemplates: [],
};

beforeAll(async () => {
  td = await createTestDatabase();
  versions = createThemeVersions({
    store: createPostgresThemeVersions(td.db),
    gate: (input) => {
      seen.push(input);
      return Promise.resolve(GATE_PASSED);
    },
  });
});
afterAll(async () => {
  await td.drop();
});

async function fresh(name: string): Promise<SeededStore> {
  seen = [];
  return seedStore(td, name);
}

/** A raw insert of a binary into a draft, as the superuser, so only the table's own rules can refuse it. */
async function insertBinary(storeId: string, path: string, content: Buffer, size = content.byteLength): Promise<void> {
  const draft = await td.admin.query<{ id: string }>(
    `INSERT INTO theme_versions (store_id, id, status, contract_version) VALUES ($1, gen_random_uuid(), 'draft', 1) RETURNING id`,
    [storeId],
  );
  const sha = createHash('sha256').update(content).digest('hex');
  await td.admin.query('INSERT INTO theme_binaries (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, $3, $4, $5, $6)', [
    storeId,
    draft.rows[0]?.id,
    path,
    content,
    size,
    sha,
  ]);
}

describe('saving a version with binaries', () => {
  it('stores them with the version, byte for byte, and reads them back', async () => {
    const s = await fresh('tb-roundtrip');
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    const back = await versions.binaries(s.id, saved.versionId);
    expect(back).toBeDefined();
    expect(Object.keys(back ?? {})).toEqual(['assets/hero.jpg']);
    expect(Buffer.from(back?.['assets/hero.jpg'] ?? []).equals(Buffer.from(JPG))).toBe(true);
    const row = await td.admin.query<{ size: number; sha256: string }>('SELECT size, sha256 FROM theme_binaries WHERE store_id = $1 AND version_id = $2', [s.id, saved.versionId]);
    expect(row.rows).toEqual([{ size: JPG.byteLength, sha256: createHash('sha256').update(JPG).digest('hex') }]);
  });

  it('a version without binaries reads as an empty set, and an unknown version as undefined', async () => {
    const s = await fresh('tb-none');
    const saved = await versions.save({ storeId: s.id, theme: { ...THEME, binaries: {}, binaryContents: undefined } });
    expect(await versions.binaries(s.id, saved.versionId)).toEqual({});
    expect(await versions.binaries(s.id, '00000000-0000-7000-8000-000000000000')).toBeUndefined();
  });

  it('gives the gate the bytes, and the published version bytes as the baseline', async () => {
    const s = await fresh('tb-gate');
    const first = await versions.save({ storeId: s.id, theme: THEME });
    await td.admin.query("UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2", [s.id, first.versionId]);
    seen = [];
    await versions.save({ storeId: s.id, parentId: first.versionId, theme: THEME });
    expect(seen[0]?.binaryContents).toEqual(THEME.binaryContents);
    expect(Object.keys(seen[0]?.publishedBinaries ?? {})).toEqual(['assets/hero.jpg']);
  });

  it("another store cannot read a version's binaries", async () => {
    const a = await fresh('tb-iso-a');
    const b = await seedStore(td, 'tb-iso-b');
    const saved = await versions.save({ storeId: a.id, theme: THEME });
    expect(await versions.binaries(b.id, saved.versionId)).toBeUndefined();
  });
});

describe('what the database refuses (0038)', () => {
  it('a binary over 2 MiB', async () => {
    const s = await fresh('tb-big');
    await expect(insertBinary(s.id, 'assets/big.jpg', Buffer.alloc(LIMITS.imageFileBytes + 1, 1))).rejects.toThrow(/theme_binaries_size_check/);
    await expect(insertBinary(s.id, 'assets/exact.jpg', Buffer.alloc(LIMITS.imageFileBytes, 1))).resolves.toBeUndefined();
  });

  it('a size that does not match the bytes', async () => {
    const s = await fresh('tb-lies');
    await expect(insertBinary(s.id, 'assets/a.jpg', Buffer.from([1, 2, 3]), 99)).rejects.toThrow(/theme_binaries_size_check/);
  });

  it.each(['layout/hero.jpg', 'assets/hero.gif', 'assets/hero.css', 'assets/../hero.jpg', 'assets/.hero.jpg', '/assets/hero.jpg', 'hero.jpg', 'assets/a b.jpg'])('the path %s', async (path) => {
    counter += 1;
    const s = await fresh(`tb-p${String(counter)}`);
    await expect(insertBinary(s.id, path, Buffer.from([1]))).rejects.toThrow(/theme_binaries_path_check/);
  });

  it('a binary added to a version that is no longer a draft, a change, and a delete on its own', async () => {
    const s = await fresh('tb-sealed');
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    const insert = td.admin.query(
      "INSERT INTO theme_binaries (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, 'assets/late.jpg', '\\x01', 1, encode(sha256('\\x01'), 'hex'))",
      [s.id, saved.versionId],
    );
    await expect(insert).rejects.toThrow(/theme_binaries.sealed/);
    await expect(td.admin.query("UPDATE theme_binaries SET path = 'assets/x.jpg' WHERE store_id = $1", [s.id])).rejects.toThrow(/theme_binaries.immutable/);
    await expect(td.admin.query('DELETE FROM theme_binaries WHERE store_id = $1', [s.id])).rejects.toThrow(/theme_binaries.immutable/);
  });
});

describe('serving a stored binary (the storefront)', () => {
  let h: Harness;
  let live: { readonly storeId: string; readonly versionId: string };
  beforeAll(async () => {
    h = await startHarness({ database: td });
    const store = await seedStore(td, 'tb-live');
    await td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
    const saved = await versions.save({ storeId: store.id, theme: THEME });
    await td.admin.query("UPDATE theme_versions SET status = 'published' WHERE store_id = $1 AND id = $2", [store.id, saved.versionId]);
    live = { storeId: store.id, versionId: saved.versionId };
  }, 60_000);
  afterAll(async () => {
    await h.close();
  });

  const get = (file: string, version = live.versionId): ReturnType<Harness['get']> => h.get(storeHost('tb-live'), `/assets/${version}/${file}`);

  it('an image the AI made is served with its own type, the bytes it had, nosniff and a cache that never expires', async () => {
    const res = await get('hero.jpg');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('immutable');
    expect(Buffer.from(res.rawPayload).equals(Buffer.from(JPG))).toBe(true);
  });

  it('a binary the version does not have, or a type that is not served, is a 404', async () => {
    expect((await get('other.jpg')).statusCode).toBe(404);
    expect((await get('hero.gif')).statusCode).toBe(404);
  });

  it('a version the host may not ask for does not serve its images either', async () => {
    const draft = await td.admin.query<{ id: string }>("INSERT INTO theme_versions (store_id, id, status, contract_version) VALUES ($1, gen_random_uuid(), 'draft', 1) RETURNING id", [live.storeId]);
    const id = draft.rows[0]?.id ?? '';
    await td.admin.query("INSERT INTO theme_binaries (store_id, version_id, path, content, size, sha256) VALUES ($1, $2, 'assets/d.jpg', '\\x01', 1, encode(sha256('\\x01'), 'hex'))", [live.storeId, id]);
    expect((await get('d.jpg', id)).statusCode).toBe(404);
  });
});
