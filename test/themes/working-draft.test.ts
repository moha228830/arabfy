// EDT-3, EDT-5 to EDT-8 (spec 11.4.1): every way of changing a theme meets on one working draft per store.
// Real Postgres with the real triggers and the real row lock; the gate is a function the test answers, so each
// test says exactly what the gate said and when. The AI path has its own file (test/studio/build-over-edit.test.ts).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { GateInput, GateTheme } from '../../src/modules/themes/application/gate/types.ts';
import { createThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { createWorkingDraft, type WorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import { createEditorDraft } from '../../src/modules/themes/application/working-draft-editor.ts';
import type { Provenance } from '../../src/modules/themes/domain/provenance.ts';
import type { GateResult } from '../../src/modules/themes/domain/gate-types.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { describeBinaries } from '../../src/modules/themes/domain/binary-sniff.ts';
import { GATE_FAILED, GATE_PASSED, seedStore, statusOf } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let drafts: WorkingDraft;
let answer: () => Promise<GateResult>;
let recheckPasses = true;
let gateRuns: GateInput[];
let counter = 0;

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const OWNER: Provenance = { source: 'editor', actorKind: 'owner', actorId: 'acc-1', summary: 'a change' };

function theme(label: string, withImage = false): GateTheme {
  const binaryContents = withImage ? { 'assets/logo.png': PNG } : {};
  return {
    files: { 'layout/theme.liquid': `{{ content_for_header }}{{ content_for_layout }}<!-- ${label} -->`, 'locales/ar.json': '{"hello":"مرحبا"}' },
    binaries: describeBinaries(binaryContents),
    binaryContents,
    symlinks: [],
    extraTemplates: [],
  };
}

beforeAll(async () => {
  td = await createTestDatabase();
  const store = createPostgresPublishStore(td.db);
  const versions = createThemeVersions({
    store: createPostgresThemeVersions(td.db),
    gate: (input) => {
      gateRuns.push(input);
      return answer();
    },
  });
  drafts = createWorkingDraft({ versions, store, recheck: () => Promise.resolve(recheckPasses ? { passed: true } : { passed: false, problems: [] }) });
});
afterAll(async () => {
  await td.drop();
});
beforeEach(() => {
  answer = () => Promise.resolve(GATE_PASSED);
  recheckPasses = true;
  gateRuns = [];
});

async function newStore(): Promise<string> {
  counter += 1;
  return (await seedStore(td, `wd-${String(counter)}-${String(Date.now() % 100000)}`)).id;
}

/** A store with one published version, the way a first build leaves it. */
async function liveStore(): Promise<{ storeId: string; liveId: string }> {
  const storeId = await newStore();
  const saved = await drafts.saveOnto(storeId, undefined, theme('live'), OWNER);
  if (!saved.ok) throw new Error('first save refused');
  const published = await drafts.publish(storeId, saved.versionId);
  if (!published.ok) throw new Error('first publish refused');
  return { storeId, liveId: saved.versionId };
}

const workingId = async (storeId: string): Promise<string | null> =>
  (await td.admin.query<{ w: string | null }>('SELECT working_version_id AS w FROM theme_state WHERE store_id = $1', [storeId])).rows[0]?.w ?? null;
const savedId = (result: { readonly ok: boolean; readonly versionId?: string | undefined }): string => result.versionId ?? '';

describe('EDT-3: a save carries the head it started from', () => {
  it('refuses a save from an old base with draft_moved, writes nothing, and leaves the head', async () => {
    const { storeId, liveId } = await liveStore();
    const first = await drafts.saveOnto(storeId, liveId, theme('mine'), OWNER);
    expect(first.ok).toBe(true);
    const before = await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions WHERE store_id = $1', [storeId]);
    const runs = gateRuns.length;

    // A second editor still holds `liveId` as its base: the head is now the first save.
    const stale = await drafts.saveOnto(storeId, liveId, theme('theirs'), { ...OWNER, source: 'code' });

    expect(stale).toEqual({ ok: false, reason: 'draft_moved' });
    expect(gateRuns).toHaveLength(runs);
    const after = await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    expect(await workingId(storeId)).toBe(savedId(first));
    expect((await drafts.head(storeId))?.versionId).toBe(savedId(first));
  });

  it('two saves from the same base at the same time: exactly one wins, the other is refused, one head', async () => {
    const { storeId, liveId } = await liveStore();
    // Both pass the early check, both are in the gate together, and only then does either reach the lock.
    let inGate = 0;
    const both = Promise.withResolvers<void>();
    answer = async () => {
      inGate += 1;
      if (inGate === 2) both.resolve();
      await both.promise;
      return GATE_PASSED;
    };

    const [a, b] = await Promise.all([drafts.saveOnto(storeId, liveId, theme('a'), OWNER), drafts.saveOnto(storeId, liveId, theme('b'), { ...OWNER, source: 'code' })]);

    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    const winner = a.ok ? a : b;
    const loser = a.ok ? b : a;
    expect(loser).toMatchObject({ ok: false, reason: 'draft_moved' });
    expect(await workingId(storeId)).toBe(savedId(winner));
    // The loser's version passed the gate but is only in the history: it is not the head and nobody can publish it.
    const orphan = !loser.ok && loser.reason === 'draft_moved' ? (loser.orphanId ?? '') : '';
    expect(orphan).not.toBe('');
    expect(await statusOf(td, storeId, orphan)).toBe('passed');
    expect(await drafts.publish(storeId, orphan)).toEqual({ ok: false, reason: 'draft_moved' });
  });

  it('an edit that started from a draft someone then discarded is refused too', async () => {
    const { storeId, liveId } = await liveStore();
    const draft = await drafts.saveOnto(storeId, liveId, theme('d'), OWNER);
    await drafts.discard(storeId);
    expect(await drafts.saveOnto(storeId, savedId(draft), theme('late'), OWNER)).toEqual({ ok: false, reason: 'draft_moved' });
  });
});

describe('EDT-5: the gate decides, and a failed gate leaves the head', () => {
  it('keeps the head where it was and records the version as failed', async () => {
    const { storeId, liveId } = await liveStore();
    const good = await drafts.saveOnto(storeId, liveId, theme('good'), OWNER);
    answer = () => Promise.resolve(GATE_FAILED);

    const bad = await drafts.saveOnto(storeId, savedId(good), theme('bad'), OWNER);

    expect(bad).toMatchObject({ ok: true, status: 'failed' });
    expect(bad.ok && bad.problems.map((p) => p.code)).toEqual(['b3.tag_not_allowed']);
    expect(await statusOf(td, storeId, savedId(bad))).toBe('failed');
    expect(await workingId(storeId)).toBe(savedId(good));
    expect((await drafts.head(storeId))?.versionId).toBe(savedId(good));
  });

  it('on a store with a published version and no draft, a failed save leaves no draft', async () => {
    const { storeId, liveId } = await liveStore();
    answer = () => Promise.resolve(GATE_FAILED);
    expect(await drafts.saveOnto(storeId, liveId, theme('bad'), OWNER)).toMatchObject({ ok: true, status: 'failed' });
    expect(await workingId(storeId)).toBeNull();
    expect(await drafts.head(storeId)).toMatchObject({ versionId: liveId, kind: 'published' });
  });
});

describe('EDT-6: a ready theme on a live store is a working draft only', () => {
  it('changes the working draft and not the published version', async () => {
    const { storeId, liveId } = await liveStore();
    const { createStarters } = await import('../../src/modules/themes/application/starters.ts');
    const { createFolderCatalog, THEMES_DIR } = await import('../../src/modules/themes/infra/starters/folder-catalog.ts');
    const starters = createStarters({ catalog: createFolderCatalog({ dir: THEMES_DIR }), drafts });

    const started = await starters.applyStarter({
      storeId,
      starterId: 'restaurant',
      choices: { storeName: { ar: 'متجري' }, palette: { primary: '#1f6f4a', secondary: '#c2410c' }, fonts: { ar: 'Cairo', en: 'Montserrat' }, defaultLanguage: 'ar' },
      actor: { kind: 'account', id: 'acc-1' },
      // The merchant was warned that this replaces the design with a draft, and said yes.
      confirmReplace: true,
    });

    expect(started).toMatchObject({ ok: true, published: false });
    const startedId = started.ok ? started.themeVersionId : '';
    expect(await statusOf(td, storeId, liveId)).toBe('published');
    expect(await statusOf(td, storeId, startedId)).toBe('passed');
    expect(await workingId(storeId)).toBe(startedId);
    expect(await drafts.head(storeId)).toMatchObject({ versionId: startedId, kind: 'working', publishedId: liveId });
    const row = await td.admin.query<{ source: string }>('SELECT source FROM theme_versions WHERE id = $1', [startedId]);
    expect(row.rows[0]?.source).toBe('starter');
  });
});

describe('EDT-7: publishing the head, and discarding it', () => {
  it('publishes the working draft, supersedes the old one and empties the draft in one go', async () => {
    const { storeId, liveId } = await liveStore();
    const draft = await drafts.saveOnto(storeId, liveId, theme('next'), OWNER);

    const published = await drafts.publish(storeId, savedId(draft));

    expect(published).toEqual({ ok: true, versionId: savedId(draft), supersededId: liveId });
    expect(await statusOf(td, storeId, savedId(draft))).toBe('published');
    expect(await statusOf(td, storeId, liveId)).toBe('superseded');
    expect(await workingId(storeId)).toBeNull();
    expect(await drafts.head(storeId)).toMatchObject({ versionId: savedId(draft), kind: 'published' });
  });

  it('publishes only the head: another version, or no draft at all, is refused and nothing changes', async () => {
    const { storeId, liveId } = await liveStore();
    expect(await drafts.publish(storeId, liveId)).toEqual({ ok: false, reason: 'nothing_to_publish' });
    const draft = await drafts.saveOnto(storeId, liveId, theme('next'), OWNER);
    expect(await drafts.publish(storeId, liveId)).toEqual({ ok: false, reason: 'draft_moved' });
    expect(await workingId(storeId)).toBe(savedId(draft));
    expect(await statusOf(td, storeId, liveId)).toBe('published');
  });

  it('re-checks first: a draft that no longer passes b2, b3 and b6 stays a draft and the live theme stays live', async () => {
    const { storeId, liveId } = await liveStore();
    const draft = await drafts.saveOnto(storeId, liveId, theme('next'), OWNER);
    recheckPasses = false;
    expect(await drafts.publish(storeId, savedId(draft))).toMatchObject({ ok: false, reason: 'recheck_failed' });
    expect(await workingId(storeId)).toBe(savedId(draft));
    expect(await statusOf(td, storeId, liveId)).toBe('published');
  });

  it('discarding empties the draft, keeps every version in the history and leaves the published one alone', async () => {
    const { storeId, liveId } = await liveStore();
    const draft = await drafts.saveOnto(storeId, liveId, theme('next'), OWNER);

    await drafts.discard(storeId);

    expect(await workingId(storeId)).toBeNull();
    expect(await statusOf(td, storeId, savedId(draft))).toBe('passed');
    expect(await statusOf(td, storeId, liveId)).toBe('published');
    expect((await drafts.head(storeId))?.versionId).toBe(liveId);
  });

  it('the database itself refuses a draft that is not a passed version of the same store', async () => {
    const { storeId, liveId } = await liveStore();
    const other = await liveStore();
    await expect(td.admin.query('UPDATE theme_state SET working_version_id = $2 WHERE store_id = $1', [storeId, liveId])).rejects.toThrow(/working_not_passed/u);
    await expect(td.admin.query('UPDATE theme_state SET working_version_id = $2 WHERE store_id = $1', [storeId, other.liveId])).rejects.toThrow();
  });
});

describe('EDT-8: a restore is a new working draft, with its pictures, and never publishes', () => {
  it('copies an old version (files and images) on top of the head and leaves the live one alone', async () => {
    const storeId = await newStore();
    const v1 = await drafts.saveOnto(storeId, undefined, theme('one', true), OWNER);
    await drafts.publish(storeId, savedId(v1));
    const v2 = await drafts.saveOnto(storeId, savedId(v1), theme('two'), OWNER);
    await drafts.publish(storeId, savedId(v2));

    const restored = await drafts.restore(storeId, savedId(v1), { actorKind: 'owner', actorId: 'acc-1' });

    expect(restored).toMatchObject({ ok: true, status: 'passed' });
    const newId = savedId(restored);
    expect(newId).not.toBe(savedId(v1));
    expect(await statusOf(td, storeId, newId)).toBe('passed');
    expect(await statusOf(td, storeId, savedId(v2))).toBe('published');
    expect(await workingId(storeId)).toBe(newId);
    const files = await td.admin.query<{ content: string }>("SELECT content FROM theme_files WHERE version_id = $1 AND path = 'layout/theme.liquid'", [newId]);
    expect(files.rows[0]?.content).toContain('<!-- one -->');
    const images = await td.admin.query<{ path: string; content: Buffer }>('SELECT path, content FROM theme_binaries WHERE version_id = $1', [newId]);
    expect(images.rows.map((r) => r.path)).toEqual(['assets/logo.png']);
    expect([...(images.rows[0]?.content ?? [])]).toEqual([...PNG]);
    const row = await td.admin.query<{ source: string; parent_id: string }>('SELECT source, parent_id FROM theme_versions WHERE id = $1', [newId]);
    expect(row.rows[0]).toEqual({ source: 'restore', parent_id: savedId(v2) });
  });

  it('held to a base, refuses when the head is another one and writes nothing', async () => {
    const storeId = await newStore();
    const v1 = await drafts.saveOnto(storeId, undefined, theme('one'), OWNER);
    await drafts.publish(storeId, savedId(v1));
    const v2 = await drafts.saveOnto(storeId, savedId(v1), theme('two'), OWNER);
    const before = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [storeId]);

    expect(await drafts.restore(storeId, savedId(v1), OWNER, { base: savedId(v1) })).toEqual({ ok: false, reason: 'draft_moved' });
    const after = await td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
    expect(await workingId(storeId)).toBe(savedId(v2));

    expect(await drafts.restore(storeId, savedId(v1), OWNER, { base: savedId(v2) })).toMatchObject({ ok: true, status: 'passed' });
  });

  it('refuses a version that does not exist or never passed', async () => {
    const { storeId } = await liveStore();
    answer = () => Promise.resolve(GATE_FAILED);
    const failed = await drafts.saveOnto(storeId, (await drafts.head(storeId))?.versionId, theme('bad'), OWNER);
    expect(await drafts.restore(storeId, savedId(failed), OWNER)).toEqual({ ok: false, reason: 'not_found' });
    expect(await drafts.restore(storeId, '00000000-0000-7000-8000-000000000000', OWNER)).toEqual({ ok: false, reason: 'not_found' });
  });
});

describe('the history says where each version came from', () => {
  it('lists every version, newest first, with source, who, when and the summary, and marks the working draft', async () => {
    const storeId = await newStore();
    const v1 = await drafts.saveOnto(storeId, undefined, theme('one'), { source: 'ai', actorKind: 'ai_job', actorId: 'job-1', summary: 'مطعم قهوة' });
    await drafts.publish(storeId, savedId(v1));
    const v2 = await drafts.saveOnto(storeId, savedId(v1), theme('two'), { source: 'editor', actorKind: 'owner', actorId: 'acc-1', summary: 'new colours' });
    const v3 = await drafts.saveOnto(storeId, savedId(v2), theme('three'), { source: 'code', actorKind: 'staff', actorId: 'staff-1' });

    const history = await drafts.history(storeId);

    expect(history.map((h) => [h.id, h.status, h.provenance.source, h.provenance.actorKind, h.provenance.actorId, h.provenance.summary, h.working])).toEqual([
      [savedId(v3), 'passed', 'code', 'staff', 'staff-1', undefined, true],
      [savedId(v2), 'passed', 'editor', 'owner', 'acc-1', 'new colours', false],
      [savedId(v1), 'published', 'ai', 'ai_job', 'job-1', 'مطعم قهوة', false],
    ]);
    expect(history.every((h) => h.createdAt instanceof Date)).toBe(true);
  });
});

describe('the shape editor port reads versions and restores from them', () => {
  it('gives any version of the store with its files and pictures, and restores one held to its base', async () => {
    const storeId = await newStore();
    const v1 = await drafts.saveOnto(storeId, undefined, theme('one', true), OWNER);
    await drafts.publish(storeId, savedId(v1));
    const v2 = await drafts.saveOnto(storeId, savedId(v1), theme('two'), OWNER);
    const port = createEditorDraft({ drafts, versions: createThemeVersions({ store: createPostgresThemeVersions(td.db), gate: () => Promise.resolve(GATE_PASSED) }) });
    const actor = { kind: 'staff', id: 'acc-9', storeId, scopes: new Set<never>() } as const;

    const live = await port.version?.(storeId, savedId(v1));
    expect(Object.keys(live?.binaries ?? {})).toEqual(['assets/logo.png']);
    expect(live?.files['layout/theme.liquid']).toContain('<!-- one -->');
    expect(await port.version?.(storeId, '00000000-0000-7000-8000-000000000000')).toBeUndefined();

    expect(await port.restore(actor, { versionId: savedId(v1), base: savedId(v1) })).toEqual({ ok: false, reason: 'draft_moved' });
    expect(await port.restore(actor, { versionId: '00000000-0000-7000-8000-000000000000', base: savedId(v2) })).toEqual({ ok: false, reason: 'not_found' });
    const restored = await port.restore(actor, { versionId: savedId(v1), base: savedId(v2) });
    expect(restored).toMatchObject({ ok: true, status: 'passed' });
    const history = await port.history(actor);
    expect(history[0]).toMatchObject({ working: true, provenance: { source: 'restore', actorKind: 'staff', actorId: 'acc-9' } });
  });
});

describe('the shape editor port over the same service', () => {
  it('saves an edit on its base, refuses a stale base, publishes the head and discards', async () => {
    const { storeId, liveId } = await liveStore();
    const settings = JSON.stringify({ current: { color_primary: '#111111' } });
    const base = await drafts.saveOnto(storeId, liveId, { ...theme('with-settings'), files: { ...theme('with-settings').files, 'config/settings_data.json': settings } }, OWNER);
    await drafts.publish(storeId, savedId(base));
    const port = createEditorDraft({ drafts, versions: createThemeVersions({ store: createPostgresThemeVersions(td.db), gate: () => Promise.resolve(GATE_PASSED) }) });
    const actor = { kind: 'owner', id: 'acc-1', storeId, scopes: new Set<never>() } as const;

    const head = await port.head(storeId);
    expect(head).toMatchObject({ versionId: savedId(base), kind: 'published', publishedId: savedId(base) });

    const saved = await port.saveDraft(actor, { storeId, base: savedId(base), edit: { theme: { color_primary: '#abcdef' } }, uploads: {} });
    expect(saved).toMatchObject({ ok: true, status: 'passed' });
    expect(await port.saveDraft(actor, { storeId, base: savedId(base), edit: { theme: { color_primary: '#000000' } }, uploads: {} })).toEqual({ ok: false, reason: 'draft_moved' });
    const row = await td.admin.query<{ source: string; actor_kind: string }>('SELECT source, actor_kind FROM theme_versions WHERE id = $1', [saved.ok ? saved.versionId : '']);
    expect(row.rows[0]).toEqual({ source: 'editor', actor_kind: 'owner' });

    expect(await port.publish(actor, { versionId: saved.ok ? saved.versionId : '' })).toMatchObject({ ok: true });
    expect(await workingId(storeId)).toBeNull();
    const again = await port.saveDraft(actor, { storeId, base: saved.ok ? saved.versionId : '', edit: { theme: { color_primary: '#222222' } }, uploads: {} });
    expect(again).toMatchObject({ ok: true });
    await port.discard(actor);
    expect(await workingId(storeId)).toBeNull();
  });
});
