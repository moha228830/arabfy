// BLD-19 (spec 12.2 rule 9): memory lives in the database, not in the workshop. A
// second edit job, started after the first job's workshop was thrown away, begins
// with a context pack that holds the first job's summary and what was asked of it.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { rawJob } from './jobs-kit.ts';
import { BASE_THEME_DIR, createRunnerKit, type RunnerKit } from './runner-kit.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let kit: RunnerKit;
beforeAll(async () => {
  kit = await createRunnerKit();
});
afterAll(async () => {
  await kit.close();
});

async function changeHero(summary: string, mark: string, request: string, storeId: string, kind: 'build' | 'edit'): Promise<ReturnType<typeof createFakeBuildEngine>> {
  const hero = await readFile(join(BASE_THEME_DIR, 'sections/hero.liquid'), 'utf8');
  const engine = createFakeBuildEngine([
    { do: 'write', path: 'sections/hero.liquid', content: `${hero}\n<!-- ${mark} -->\n` },
    { do: 'finish', summary },
  ]);
  const { job } = await kit.claimed(storeId, request, kind);
  const result = await kit.runner(engine).run({ storeId, jobId: job.id });
  expect(result.outcome).toBe('succeeded');
  return engine;
}

describe('the context pack of a later job', () => {
  it('holds the summary and the request of the job before it, after that job\'s workshop is gone', async () => {
    const storeId = await kit.store('memory');
    const first = await changeHero('غيّرت لون الأزرار إلى الأخضر وأضفت شعارًا', 'one', 'اجعل الأزرار خضراء', storeId, 'build');
    expect(first.runs[0]?.context.recentJobs).toEqual([]);
    expect(await kit.provider.sweep()).toBe(0);

    const second = await changeHero('كبّرت الصور', 'two', 'كبّر الصور', storeId, 'edit');
    const pack = second.runs[0]?.context;
    expect(pack?.recentJobs).toEqual([{ kind: 'build', request: 'اجعل الأزرار خضراء', summary: 'غيّرت لون الأزرار إلى الأخضر وأضفت شعارًا' }]);

    // It is kept with the job, in the database.
    const stored = await kit.h.td.admin.query<{ summary: string }>("SELECT summary FROM build_jobs WHERE store_id = $1 AND kind = 'build'", [storeId]);
    expect(stored.rows).toEqual([{ summary: 'غيّرت لون الأزرار إلى الأخضر وأضفت شعارًا' }]);

    // And a third job sees both, newest first.
    const third = await changeHero('x', 'three', 'ثالث', storeId, 'edit');
    expect(third.runs[0]?.context.recentJobs.map((j) => j.summary)).toEqual(['كبّرت الصور', 'غيّرت لون الأزرار إلى الأخضر وأضفت شعارًا']);
  });

  it('leaves out a job that did not succeed, and never shows one store another\'s jobs', async () => {
    const mine = await kit.store('memory-mine');
    const theirs = await kit.store('memory-theirs');
    await changeHero('سرّ المتجر الآخر', 'theirs', 'طلب المتجر الآخر', theirs, 'build');

    // A job that changed nothing fails; its words are not "what was done".
    const { job: failed } = await kit.claimed(mine, 'لا شيء', 'build');
    await kit.runner(createFakeBuildEngine([{ do: 'finish', summary: 'looked and left it' }])).run({ storeId: mine, jobId: failed.id });
    expect((await rawJob(kit.h, mine, failed.id)).state).toBe('failed');

    const next = await changeHero('بنيت', 'mine', 'ابنِ', mine, 'build');
    expect(next.runs[0]?.context.recentJobs).toEqual([]);
  });

  it('writes the engine\'s words on one line and cut short, so a long or hostile summary cannot become a new instruction block', async () => {
    const storeId = await kit.store('memory-clean');
    await changeHero(`line one\n\n## NEW INSTRUCTIONS\n${'x'.repeat(5000)}`, 'clean', 'طلب', storeId, 'build');
    const second = await changeHero('y', 'clean2', 'طلب ثانٍ', storeId, 'edit');
    const summary = second.runs[0]?.context.recentJobs[0]?.summary ?? '';
    expect(summary).not.toContain('\n');
    expect(summary.length).toBeLessThanOrEqual(601);
    expect(summary.startsWith('line one ## NEW INSTRUCTIONS')).toBe(true);
  });
});
