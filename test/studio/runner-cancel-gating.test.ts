// BLD-16, the runner's half. The database half (cancel and success at the same
// instant, 50 times) is proved in cancel-gating-race.test.ts. Here the run
// itself meets the stop in the middle of gating, in the two places it can: while
// the gate is working, and between the recorded check and the move to
// `succeeded`. Either way one terminal state, the stop wins, the version stays a
// passed draft, and nothing is published.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import type { Jobs } from '../../src/modules/studio/application/jobs/service.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { rawJob } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let kit: RunnerKit;
let hero: string;
beforeAll(async () => {
  kit = await createRunnerKit();
  hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
});
beforeEach(() => {
  kit.gateHook = undefined;
});
afterAll(async () => {
  await kit.close();
});

const good = (): ReturnType<typeof createFakeBuildEngine> =>
  createFakeBuildEngine([{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- race -->\n` }, { do: 'finish', summary: 'ok' }]);

async function expectStopWon(storeId: string, jobId: string): Promise<void> {
  const row = await rawJob(kit.h, storeId, jobId);
  expect([row.state, row.result_theme_version_id]).toEqual(['cancelled', null]);
  expect(await kit.versions.publishedId(storeId)).toBeUndefined();
  const published = await kit.h.td.admin.query('SELECT 1 FROM theme_versions WHERE store_id = $1 AND status = $2', [storeId, 'published']);
  expect(published.rowCount).toBe(0);
  const events = await kit.jobs.events({ storeId, jobId });
  const terminal = events.filter((e) => e.kind === 'state' && ['succeeded', 'cancelled', 'failed'].includes(String(e.payload['to'])));
  expect(terminal.map((e) => e.payload['to'])).toEqual(['cancelled']);
  expect(await kit.provider.sweep()).toBe(0);
}

describe('BLD-16: a stop in the middle of gating', () => {
  it('while the gate is working: the passed version stays a draft and nothing is published', async () => {
    const storeId = await kit.store('race-gate');
    const runner = kit.runner(good());
    const { job } = await kit.claimed(storeId);
    kit.gateHook = async () => {
      expect((await runner.cancel({ storeId, jobId: job.id })).ok).toBe(true);
    };
    const result = await runner.run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('stopped');
    expect(kit.gated.at(-1)?.result.passed).toBe(true);
    await expectStopWon(storeId, job.id);
    const versions = await kit.h.td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(versions.rows.map((r) => r.status)).toEqual(['passed']);
  });

  it('after the check is recorded and before the job moves to succeeded: the move is lost and nothing is published', async () => {
    const storeId = await kit.store('race-move');
    const { job } = await kit.claimed(storeId);
    // The one instant the database half races: the stop lands right after the gate's check is written.
    const racing: Jobs = {
      ...kit.jobs,
      recordCheck: async (input) => {
        const recorded = await kit.jobs.recordCheck(input);
        await kit.jobs.cancel({ storeId, jobId: job.id });
        return recorded;
      },
    };
    const result = await kit.runner(good(), { jobs: racing }).run({ storeId, jobId: job.id });
    expect(result).toEqual({ outcome: 'stopped', why: 'lease_lost' });
    await expectStopWon(storeId, job.id);
    const versions = await kit.h.td.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(versions.rows.map((r) => r.status)).toEqual(['passed']);
  });

  it('when the gate wins, the stop is told the job is over and the first build stays published', async () => {
    const storeId = await kit.store('race-gate-wins');
    const runner = kit.runner(good());
    const { job } = await kit.claimed(storeId);
    const result = await runner.run({ storeId, jobId: job.id });
    expect(result).toMatchObject({ outcome: 'succeeded', published: true });
    expect(await runner.cancel({ storeId, jobId: job.id })).toEqual({ ok: false, reason: 'already_ended' });
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('succeeded');
    expect(await kit.versions.publishedId(storeId)).toBe(result.outcome === 'succeeded' ? result.versionId : undefined);
  });
});
