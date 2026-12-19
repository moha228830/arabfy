// The engine asks the merchant (spec 12.2): the job waits for the answer with its
// workshop closed, and when the answer comes a worker takes the job and the
// engine starts again with the question and the answer in its context pack.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { answersOf } from '../../src/modules/studio/application/runner/context.ts';
import { BASE_THEME_DIR, OWNER, createRunnerKit, type RunnerKit } from './runner-kit.ts';
import { rawJob } from './jobs-kit.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

describe('a question and its answer', () => {
  it('closes the workshop while it waits, and the next run knows what was asked and answered', async () => {
    const storeId = await kit.store('question');
    const hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
    const engine = createFakeBuildEngine((_input, run) =>
      run === 0
        ? [{ do: 'say', text: 'thinking' }, { do: 'ask', text: 'أي لون تفضّل؟', options: ['ذهبي', 'فضي'] }]
        : [{ do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- gold -->\n` }, { do: 'finish', summary: 'ok' }],
    );
    const runner = kit.runner(engine);
    const { job } = await kit.claimed(storeId);

    expect(await runner.run({ storeId, jobId: job.id })).toEqual({ outcome: 'asked' });
    const waiting = await rawJob(kit.h, storeId, job.id);
    expect([waiting.state, waiting.lease_owner]).toEqual(['waiting_answer', null]);
    expect(await kit.provider.sweep()).toBe(0);
    const question = (await kit.jobs.events({ storeId, jobId: job.id })).find((e) => e.kind === 'question');
    expect(question?.payload['text']).toBe('أي لون تفضّل؟\n- ذهبي\n- فضي');

    expect((await kit.jobs.answer({ storeId, jobId: job.id, text: 'ذهبي' })).ok).toBe(true);
    const next = await kit.jobs.claimNext(OWNER);
    expect(next?.id).toBe(job.id);
    const result = await runner.run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded');
    expect(engine.runs).toHaveLength(2);
    expect(engine.runs[0]?.context.answers).toEqual([]);
    expect(engine.runs[1]?.context.answers).toEqual([{ question: 'أي لون تفضّل؟\n- ذهبي\n- فضي', answer: 'ذهبي' }]);
    expect(engine.runs[1]?.workshop.id).not.toBe(engine.runs[0]?.workshop.id);
    const moves = (await kit.jobs.events({ storeId, jobId: job.id })).filter((e) => e.kind === 'state').map((e) => `${String(e.payload['from'])}>${String(e.payload['to'])}`);
    expect(moves).toEqual(['queued>running', 'running>waiting_answer', 'waiting_answer>running', 'running>gating', 'gating>succeeded']);
  });

  it('a question that is still waiting has no answer in the pack', () => {
    const at = new Date(0);
    expect(answersOf([{ seq: 1, kind: 'question', payload: { text: 'q' }, createdAt: at }])).toEqual([]);
    expect(
      answersOf([
        { seq: 1, kind: 'question', payload: { text: 'q1' }, createdAt: at },
        { seq: 2, kind: 'answer', payload: { text: 'a1' }, createdAt: at },
        { seq: 3, kind: 'question', payload: { text: 'q2' }, createdAt: at },
      ]),
    ).toEqual([{ question: 'q1', answer: 'a1' }]);
  });
});
