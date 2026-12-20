// THM-11 (spec 11.4): a rollback runs the gate's re-check again, on today's
// contract. A version that passed long ago and uses a tag the contract no
// longer allows is refused, and the refusal names the tag and the file. The
// publisher, the re-check and the gate are the real ones; the only thing
// planted is the old version, whose files the database never judges.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateRecheck } from '../../src/modules/themes/application/gate/recheck.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createThemePublisher, type ThemePublisher } from '../../src/modules/themes/application/publish.ts';
import { createGateDeps } from '../../src/modules/themes/infra/gate/index.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { noBrowser } from './fixtures/gate/helpers.ts';
import { seedProduct, seedStore, seedVersion, statusOf, type SeededStore } from './db-seed.ts';
import { revisionOf } from './revision-kit.ts';
import { baseThemeFiles } from './storefront-kit.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let pool: RenderPool;
let publisher: ThemePublisher;
let shop: SeededStore;
let previousDatabase: string | undefined;

/** The theme files of a version as the database holds them, the way the publish wiring hands them to the gate. */
async function loadTheme(storeId: string, versionId: string): Promise<GateInput | undefined> {
  const rows = await td.admin.query<{ path: string; content: string }>('SELECT path, content FROM theme_files WHERE store_id = $1 AND version_id = $2', [
    storeId,
    versionId,
  ]);
  if (rows.rowCount === 0) return undefined;
  return { files: Object.fromEntries(rows.rows.map((r) => [r.path, r.content])), binaries: {}, symlinks: [], extraTemplates: [] };
}

beforeAll(async () => {
  td = await createTestDatabase();
  previousDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = td.name; // the render workers connect from the environment
  pool = createRenderPool({ size: 2 });
  await pool.ready();
  const recheck = createGateRecheck({ gate: createGateDeps({ renderer: pool, browser: noBrowser }), loadTheme });
  publisher = createThemePublisher({ store: createPostgresPublishStore(td.db), recheck });
  shop = await seedStore(td, 'regate-shop');
  await seedProduct(td, shop.id, { handle: 'oud', titleEn: 'Oud', titleAr: 'عود' });
});

afterAll(async () => {
  await pool.close();
  if (previousDatabase === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = previousDatabase;
  await td.drop();
});

/** The base theme with `{% include %}` (a tag the contract does not allow) added to a section. */
async function withRetiredTag(): Promise<Record<string, string>> {
  const files = { ...(await baseThemeFiles()) };
  const hero = files['sections/hero.liquid'];
  if (hero === undefined) throw new Error('the base theme has no sections/hero.liquid');
  files['sections/hero.liquid'] = `{% include 'old-snippet' %}${hero}`;
  return files;
}

/** A store with an older, superseded version made of `oldFiles`, and the base theme published after it. */
async function storeWith(subdomain: string, oldFiles: Record<string, string>): Promise<{ store: SeededStore; old: string; live: string }> {
  const store = await seedStore(td, subdomain);
  await seedProduct(td, store.id, { handle: 'oud' });
  const old = await seedVersion(td, store.id, { final: 'superseded', files: oldFiles });
  const live = await seedVersion(td, store.id, { final: 'published', files: await baseThemeFiles() });
  return { store, old, live };
}

describe('THM-11: a rollback is gated again', () => {
  it('refuses a version that uses a tag no longer allowed, naming the tag and the file, and changes nothing', async () => {
    const { store, old, live } = await storeWith('regate-refuse', await withRetiredTag());
    const revision = await revisionOf(td, store.id);

    const result = await publisher.rollback(store.id, old);
    expect(result.ok).toBe(false);
    if (result.ok || result.reason !== 'recheck_failed') throw new Error(`expected recheck_failed, got ${JSON.stringify(result)}`);
    expect(result.problems).toEqual([
      expect.objectContaining({ code: 'b3.tag_not_allowed', file: 'sections/hero.liquid' }),
    ]);
    const [problem] = result.problems;
    expect(problem?.message.en).toContain('"include"');
    expect(problem?.message.ar).toContain('"include"');

    expect(await statusOf(td, store.id, old)).toBe('superseded');
    expect(await statusOf(td, store.id, live)).toBe('published');
    expect(await revisionOf(td, store.id)).toBe(revision);
  });

  it('the refused version did pass the gate when it was saved: an old `passed` is not enough', async () => {
    const { store, old } = await storeWith('regate-old-pass', await withRetiredTag());
    const stored = await td.admin.query<{ gate_result: { passed: boolean } }>('SELECT gate_result FROM theme_versions WHERE id = $1', [old]);
    expect(stored.rows[0]?.gate_result.passed).toBe(true);
    expect((await publisher.rollback(store.id, old)).ok).toBe(false);
  });

  it('refuses a publish of a passed version the same way', async () => {
    const { store, live } = await storeWith('regate-publish', await baseThemeFiles());
    const next = await seedVersion(td, store.id, { final: 'passed', files: await withRetiredTag() });
    const result = await publisher.publish(store.id, next);
    expect(result).toMatchObject({ ok: false, reason: 'recheck_failed', problems: [{ code: 'b3.tag_not_allowed' }] });
    expect(await statusOf(td, store.id, live)).toBe('published');
    expect(await statusOf(td, store.id, next)).toBe('passed');
  });

  it('rolls back to an older version that is still allowed', async () => {
    const { store, old: older, live } = await storeWith('regate-allowed', await baseThemeFiles());
    expect(await publisher.rollback(store.id, older)).toEqual({ ok: true, versionId: older, supersededId: live, alreadyPublished: false });
    expect(await statusOf(td, store.id, older)).toBe('published');
    expect(await statusOf(td, store.id, live)).toBe('superseded');
  });

  it('refuses a version whose files are gone, rather than trusting its old result', async () => {
    const { store, old: empty, live } = await storeWith('regate-empty', {});
    const result = await publisher.rollback(store.id, empty);
    expect(result).toMatchObject({ ok: false, reason: 'recheck_failed', problems: [{ code: 'gate.version_missing' }] });
    expect(await statusOf(td, store.id, live)).toBe('published');
  });
});
