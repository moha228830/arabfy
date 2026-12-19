// Saving a theme version (spec 11.4): the draft row, its files and the gate's
// verdict, written the way 0004 allows and no other way. The gate is a function
// passed in, so each test says exactly what the gate answered; the database is
// real, so the triggers and constraints of 0004 judge what this writes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isUuidV7 } from '../../src/kernel/ids.ts';
import { CONTRACT_VERSION } from '../../src/modules/themes/domain/contract.ts';
import { GATE_CHECKS, type GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import type { GateInput, GateTheme } from '../../src/modules/themes/application/gate/types.ts';
import { createThemePublisher } from '../../src/modules/themes/application/publish.ts';
import { createThemeVersions, type ThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { GATE_FAILED, GATE_PASSED, seedStore, sha256Hex, statusOf, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let seen: GateInput[];
let answer: () => Promise<GateResult>;
let versions: ThemeVersions;

const THEME: GateTheme = {
  files: { 'layout/theme.liquid': '{{ content_for_header }}{{ content_for_layout }}', 'locales/ar.json': '{"hello":"مرحبا"}' },
  binaries: {},
  symlinks: [],
  extraTemplates: [],
};

beforeAll(async () => {
  td = await createTestDatabase();
  versions = createThemeVersions({
    store: createPostgresThemeVersions(td.db),
    gate: (input) => {
      seen.push(input);
      return answer();
    },
  });
});
afterAll(async () => {
  await td.drop();
});

async function fresh(name: string): Promise<SeededStore> {
  seen = [];
  answer = () => Promise.resolve(GATE_PASSED);
  return seedStore(td, name);
}

async function rows(storeId: string): Promise<{ id: string; status: string; parent_id: string | null; contract_version: number; gate_result: unknown }[]> {
  const r = await td.admin.query<{ id: string; status: string; parent_id: string | null; contract_version: number; gate_result: unknown }>(
    'SELECT id, status, parent_id, contract_version, gate_result FROM theme_versions WHERE store_id = $1 ORDER BY created_at, id',
    [storeId],
  );
  return r.rows;
}

describe('saving a version that passes the gate', () => {
  it('stores a passed version with its files, its result and the current contract version', async () => {
    const s = await fresh('sv-pass');
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    expect(saved.status).toBe('passed');
    expect(saved.result).toEqual(GATE_PASSED);
    expect(isUuidV7(saved.versionId)).toBe(true);
    expect(await rows(s.id)).toEqual([
      { id: saved.versionId, status: 'passed', parent_id: null, contract_version: CONTRACT_VERSION, gate_result: GATE_PASSED },
    ]);
    const files = await td.admin.query<{ path: string; content: string; size: number; sha256: string }>(
      'SELECT path, content, size, sha256 FROM theme_files WHERE store_id = $1 AND version_id = $2 ORDER BY path',
      [s.id, saved.versionId],
    );
    expect(files.rows).toEqual(
      Object.entries(THEME.files).toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([path, content]) => ({
        path,
        content,
        size: Buffer.byteLength(content, 'utf8'),
        sha256: sha256Hex(content),
      })),
    );
    expect(await versions.files(s.id, saved.versionId)).toEqual(THEME.files);
  });

  it('records the version it was built from', async () => {
    const s = await fresh('sv-parent');
    const first = await versions.save({ storeId: s.id, theme: THEME });
    const second = await versions.save({ storeId: s.id, parentId: first.versionId, theme: THEME });
    expect((await rows(s.id)).find((r) => r.id === second.versionId)?.parent_id).toBe(first.versionId);
  });

  it('the same files saved twice are two versions, never one overwritten', async () => {
    const s = await fresh('sv-twice');
    const a = await versions.save({ storeId: s.id, theme: THEME });
    const b = await versions.save({ storeId: s.id, theme: THEME });
    expect(a.versionId).not.toBe(b.versionId);
    expect(await rows(s.id)).toHaveLength(2);
  });

  it('a passed version can be published, and only through the gate it came from', async () => {
    const s = await fresh('sv-publish');
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    const publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck: () => Promise.resolve({ passed: true }) });
    expect((await publisher.publish(s.id, saved.versionId)).ok).toBe(true);
    expect(await statusOf(td, s.id, saved.versionId)).toBe('published');
    expect(await versions.publishedId(s.id)).toBe(saved.versionId);
  });
});

describe('what the gate is asked', () => {
  it('gets the files, the store, and the published version as the baseline', async () => {
    const s = await fresh('sv-baseline');
    const first = await versions.save({ storeId: s.id, theme: THEME });
    const publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck: () => Promise.resolve({ passed: true }) });
    await publisher.publish(s.id, first.versionId);
    seen = [];
    const next: GateTheme = { ...THEME, files: { ...THEME.files, 'locales/en.json': '{"hello":"hi"}' } };
    await versions.save({ storeId: s.id, parentId: first.versionId, theme: next });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.storeId).toBe(s.id);
    expect(seen[0]?.files).toEqual(next.files);
    expect(seen[0]?.publishedFiles).toEqual(THEME.files);
  });

  it('a store with nothing published has no baseline', async () => {
    const s = await fresh('sv-nobaseline');
    await versions.save({ storeId: s.id, theme: THEME });
    expect(seen[0]?.publishedFiles).toBeUndefined();
  });
});

describe('saving a version that does not pass', () => {
  it('stores it failed, with the result, and the publisher refuses it', async () => {
    const s = await fresh('sv-fail');
    answer = () => Promise.resolve(GATE_FAILED);
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    expect(saved.status).toBe('failed');
    expect(saved.result).toEqual(GATE_FAILED);
    expect((await rows(s.id))[0]).toMatchObject({ status: 'failed', gate_result: GATE_FAILED });
    const publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck: () => Promise.resolve({ passed: true }) });
    expect(await publisher.publish(s.id, saved.versionId)).toEqual({ ok: false, reason: 'not_publishable', status: 'failed' });
  });

  it('a result that says passed without all eleven checks is stored failed, never passed', async () => {
    const s = await fresh('sv-partial');
    answer = () => Promise.resolve({ ...GATE_PASSED, checks: GATE_PASSED.checks.slice(0, 10) });
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    expect(saved.status).toBe('failed');
    expect(saved.result.passed).toBe(false);
    expect((await rows(s.id))[0]?.status).toBe('failed');
  });

  it('a result that says failed while every check passes is stored failed', async () => {
    const s = await fresh('sv-liar');
    answer = () => Promise.resolve({ ...GATE_PASSED, passed: false });
    expect((await versions.save({ storeId: s.id, theme: THEME })).status).toBe('failed');
  });

  it('a result with a failed check cannot be passed even if it says so', async () => {
    const s = await fresh('sv-lies');
    answer = () => Promise.resolve({ ...GATE_FAILED, passed: true });
    const saved = await versions.save({ storeId: s.id, theme: THEME });
    expect(saved.status).toBe('failed');
    expect(saved.result.passed).toBe(false);
  });
});

describe('when the gate itself breaks', () => {
  it('the error goes up and the version stays a draft with its files, never passed', async () => {
    const s = await fresh('sv-throws');
    answer = () => Promise.reject(new Error('the renderer is gone'));
    await expect(versions.save({ storeId: s.id, theme: THEME })).rejects.toThrow('the renderer is gone');
    const [only] = await rows(s.id);
    expect(only).toMatchObject({ status: 'draft', gate_result: null });
    expect(GATE_CHECKS).toHaveLength(11);
  });
});

describe('stores are separate', () => {
  it('files and the published id of one store are not visible from another', async () => {
    const a = await fresh('sv-iso-a');
    const b = await seedStore(td, 'sv-iso-b');
    const saved = await versions.save({ storeId: a.id, theme: THEME });
    expect(await versions.files(b.id, saved.versionId)).toBeUndefined();
    expect(await versions.publishedId(b.id)).toBeUndefined();
  });

  it('a parent from another store is refused', async () => {
    const a = await fresh('sv-par-a');
    const b = await seedStore(td, 'sv-par-b');
    const other = await versions.save({ storeId: b.id, theme: THEME });
    await expect(versions.save({ storeId: a.id, parentId: other.versionId, theme: THEME })).rejects.toThrow();
    expect(await rows(a.id)).toEqual([]);
  });
});
