// How a run ends when the engine fails (spec 12.2 rule 6, BLD-6's job half): the
// job fails with a typed reason and a message the merchant can read, a retryable
// failure is run again while attempts remain, and nothing is published.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { merchantMessage } from '../../src/modules/studio/application/runner/failure.ts';
import { triesLeft } from '../../src/modules/studio/application/runner/engine-pass.ts';
import { createFakeBuildEngine, type FakeStep } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { rawJob, revokedAt } from './jobs-kit.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

const fail = (cause: 'provider' | 'engine', retryable: boolean, message: string): readonly FakeStep[] => [{ do: 'fail', cause, retryable, message }];

describe('BLD-6, the job half: a provider that stays down', () => {
  it('fails the job as provider_unavailable with the temporary-problem message, after the allowed retries', async () => {
    const storeId = await kit.store('provider');
    const engine = createFakeBuildEngine(fail('provider', true, 'the relay answered 429 three times'));
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'failed', failureReason: 'provider_unavailable' });
    expect(engine.runs).toHaveLength(triesLeft(0));
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.failure_reason]).toEqual(['failed', 'provider_unavailable']);
    expect(merchantMessage('provider_unavailable')).toContain('مشكلة مؤقتة');
    // The merchant's feed says it in words, and never shows what the provider said.
    const steps = (await kit.jobs.events({ storeId, jobId: job.id })).filter((e) => e.kind === 'step').map((e) => e.payload['text']);
    expect(steps).toContain(merchantMessage('provider_unavailable'));
    expect(JSON.stringify(steps)).not.toContain('429');
    expect(await kit.versions.publishedId(storeId)).toBeUndefined();
    expect((await revokedAt(kit.h, storeId, job.id)).every((r) => r !== null)).toBe(true);
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('a provider that fails once and then answers lets the job go on', async () => {
    const storeId = await kit.store('provider-once');
    const engine = createFakeBuildEngine((_input, run) => (run === 0 ? fail('provider', true, 'busy') : [{ do: 'finish', summary: 'looked around' }]));
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });
    expect(engine.runs).toHaveLength(2);
    // The second run finished without a change: the job ended for that reason, not for the provider's.
    expect(result).toEqual({ outcome: 'failed', failureReason: 'nothing_changed' });
  });
});

describe('the other ways an engine fails', () => {
  it('a failure that is not retryable is not run again', async () => {
    const storeId = await kit.store('fatal');
    const engine = createFakeBuildEngine(fail('provider', false, 'the model provider refused the request (400)'));
    const { job } = await kit.claimed(storeId);
    expect(await kit.runner(engine).run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'provider_unavailable' });
    expect(engine.runs).toHaveLength(1);
  });

  it('a cost cap is the budget running out, not a temporary problem', async () => {
    const storeId = await kit.store('budget');
    const engine = createFakeBuildEngine(fail('provider', false, 'cost_cap: job_cap_reached (402)'));
    const { job } = await kit.claimed(storeId);
    expect(await kit.runner(engine).run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'budget_exhausted' });
    expect((await rawJob(kit.h, storeId, job.id)).failure_reason).toBe('budget_exhausted');
  });

  it('a cap reached after the work is done keeps the work: the theme is still checked, and a first build that passes is published', async () => {
    const storeId = await kit.store('budget-after-work');
    const hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
    const engine = createFakeBuildEngine([
      { do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- clothes -->\n` },
      { do: 'fail', cause: 'provider', retryable: false, message: 'cost_cap: job_cap_reached (402)' },
    ]);
    const { job } = await kit.claimed(storeId);
    const result = await kit.runner(engine).run({ storeId, jobId: job.id });
    expect(result.outcome).toBe('succeeded');
    if (result.outcome !== 'succeeded') return;
    expect(result.published).toBe(true);
    expect(engine.runs).toHaveLength(1);
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('succeeded');
  });

  it('a cap reached after work the gate refuses ends as the budget, with no repair it cannot pay for, and publishes nothing', async () => {
    const storeId = await kit.store('budget-bad-work');
    const engine = createFakeBuildEngine([
      { do: 'write', path: 'sections/hero.liquid', content: '{% if %}' },
      { do: 'fail', cause: 'provider', retryable: false, message: 'cost_cap: job_cap_reached (402)' },
    ]);
    const { job } = await kit.claimed(storeId);
    expect(await kit.runner(engine).run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'budget_exhausted' });
    expect(engine.runs).toHaveLength(1);
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.failure_reason]).toEqual(['failed', 'budget_exhausted']);
    expect(await kit.versions.publishedId(storeId)).toBeUndefined();
  });

  it('a broken engine is engine_error, with its own words kept out of the merchant\'s feed', async () => {
    const storeId = await kit.store('engine');
    const engine = createFakeBuildEngine(fail('engine', false, 'TypeError: secret internals'));
    const { job } = await kit.claimed(storeId);
    expect(await kit.runner(engine).run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'engine_error' });
    const steps = (await kit.jobs.events({ storeId, jobId: job.id })).filter((e) => e.kind === 'step');
    expect(JSON.stringify(steps)).not.toContain('secret internals');
    expect(kit.logs.some((l) => l.includes('secret internals'))).toBe(true);
  });

  it('an engine that throws is caught: the job fails honestly and the workshop is gone', async () => {
    const storeId = await kit.store('throws');
    const { job } = await kit.claimed(storeId);
    const runner = kit.runner({ name: 'throws', run: () => Promise.reject(new Error('boom')) });
    expect(await runner.run({ storeId, jobId: job.id })).toEqual({ outcome: 'failed', failureReason: 'engine_error' });
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('failed');
    expect(await kit.provider.sweep()).toBe(0);
  });

  it('a job another worker holds is not run', async () => {
    const storeId = await kit.store('foreign');
    const { job } = await kit.claimed(storeId);
    const runner = kit.runner(createFakeBuildEngine([{ do: 'finish', summary: 'x' }]), { owner: 'somebody-else' });
    expect(await runner.run({ storeId, jobId: job.id })).toEqual({ outcome: 'stopped', why: 'lease_lost' });
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('running');
  });
});

describe('the retries of the contract', () => {
  it('count what recoveries already used: two attempts in all, never fewer than one run', () => {
    expect([triesLeft(0), triesLeft(1), triesLeft(2), triesLeft(5)]).toEqual([2, 1, 1, 1]);
  });
});
