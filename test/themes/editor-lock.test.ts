// THM-19: the theme editor is read-only while a build job runs on the store
// (spec 11.4). A save from the editor is refused with a reason and writes
// nothing; a store with no active job saves as before; another store's job does
// not lock this one. "Running" is the studio's own meaning of an active job: one
// that is queued, running, waiting for an answer, gating or repairing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createThemeEditorSave, type ThemeEditorSave } from '../../src/modules/themes/application/editor-save.ts';
import { createThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import type { GateTheme } from '../../src/modules/themes/application/gate/types.ts';
import { createPostgresBuildJobActivity } from '../../src/modules/themes/infra/postgres-build-job-activity.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { newId } from '../../src/kernel/ids.ts';
import { GATE_PASSED, seedStore, type SeededStore } from './db-seed.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let editor: ThemeEditorSave;
let gateRuns = 0;

const THEME: GateTheme = {
  files: { 'layout/theme.liquid': '{{ content_for_header }}{{ content_for_layout }}', 'locales/ar.json': '{"hello":"مرحبا"}' },
  binaries: {},
  symlinks: [],
  extraTemplates: [],
};

beforeAll(async () => {
  td = await createTestDatabase();
  const versions = createThemeVersions({
    store: createPostgresThemeVersions(td.db),
    gate: () => {
      gateRuns += 1;
      return Promise.resolve(GATE_PASSED);
    },
  });
  editor = createThemeEditorSave({ versions, jobs: createPostgresBuildJobActivity(td.db) });
});
afterAll(async () => {
  await td.drop();
});

const ACTIVE = ['queued', 'running', 'waiting_answer', 'gating', 'repairing'] as const;
const ENDED = ['succeeded', 'failed', 'cancelled', 'timed_out'] as const;
type JobState = (typeof ACTIVE)[number] | (typeof ENDED)[number];

/** Plants a job in a state the application would reach through its own moves (those are the studio's tests). */
async function plantJob(storeId: string, state: JobState): Promise<void> {
  const leased = state === 'running' || state === 'gating' || state === 'repairing';
  const client = await td.admin.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL session_replication_role = 'replica'");
    await client.query(
      `INSERT INTO build_jobs (store_id, id, account_id, kind, state, request, failure_reason, last_reason, created_at, state_since, lease_owner, heartbeat_at, work_started_at)
       VALUES ($1, $2, $3, 'edit', $4, 'x', $5, $6, now(), now(), $7, $8, $9)`,
      [
        storeId,
        newId(),
        newId(),
        state,
        state === 'failed' ? 'engine_error' : null,
        state === 'queued' ? null : 'claimed',
        leased ? 'w' : null,
        leased ? new Date() : null,
        leased ? new Date() : null,
      ],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const versionCount = async (storeId: string): Promise<number> =>
  Number((await td.admin.query<{ n: string }>('SELECT count(*) AS n FROM theme_versions WHERE store_id = $1', [storeId])).rows[0]?.n);

describe('THM-19: a save from the theme editor during a build job', () => {
  it.each(ACTIVE)('is refused while a job is %s, and writes no version and runs no gate', async (state) => {
    const s: SeededStore = await seedStore(td, `lock-${state.replaceAll('_', '-')}`);
    await plantJob(s.id, state);
    const before = gateRuns;
    expect(await editor.save({ storeId: s.id, theme: THEME })).toEqual({ ok: false, reason: 'build_running' });
    expect(await versionCount(s.id)).toBe(0);
    expect(gateRuns).toBe(before);
  });

  it.each(ENDED)('is allowed once the job has ended (%s)', async (state) => {
    const s = await seedStore(td, `lock-ended-${state.replaceAll('_', '-')}`);
    await plantJob(s.id, state);
    const saved = await editor.save({ storeId: s.id, theme: THEME });
    expect(saved.ok).toBe(true);
    expect(await versionCount(s.id)).toBe(1);
  });

  it('is allowed on a store that never had a job', async () => {
    const s = await seedStore(td, 'lock-none');
    const saved = await editor.save({ storeId: s.id, theme: THEME });
    expect(saved.ok && saved.saved.status).toBe('passed');
  });

  it("is not locked by another store's job", async () => {
    const busy = await seedStore(td, 'lock-busy');
    const calm = await seedStore(td, 'lock-calm');
    await plantJob(busy.id, 'running');
    expect((await editor.save({ storeId: calm.id, theme: THEME })).ok).toBe(true);
    expect(await editor.save({ storeId: busy.id, theme: THEME })).toEqual({ ok: false, reason: 'build_running' });
  });

  it('does not stop the build job\'s own saves: the lock is on the editor path, not on createThemeVersions', async () => {
    const s = await seedStore(td, 'lock-job-own');
    await plantJob(s.id, 'gating');
    const versions = createThemeVersions({ store: createPostgresThemeVersions(td.db), gate: () => Promise.resolve(GATE_PASSED) });
    expect((await versions.save({ storeId: s.id, theme: THEME })).status).toBe('passed');
  });
});
