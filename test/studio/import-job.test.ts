// BLD-22 (spec 12.2): an import job that makes only drafts has no theme to gate,
// so the data check is its judge. It ends `succeeded` with a passing data-check
// record (a job that changed no theme still has a check on file), and a draft that
// breaks its schema fails the job. Real runner, real workshop, real Postgres.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { rawJob } from './jobs-kit.ts';
import { createDataRun, type DataRun } from './support/data-run.ts';
import { pdfSaying } from './support/data-door.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let run: DataRun;
beforeAll(async () => {
  run = await createDataRun();
});
afterAll(async () => {
  await run.close();
});

interface CheckRow {
  readonly checker: string;
  readonly round: number;
  readonly passed: boolean;
  readonly theme_version_id: string | null;
  readonly result: { passed: boolean; drafts?: number; problems?: { code: string; entity: string; id: string }[] };
}

async function checks(jobId: string): Promise<CheckRow[]> {
  return (await run.kit.h.td.admin.query<CheckRow>('SELECT checker, round, passed, theme_version_id, result FROM job_checks WHERE job_id = $1 ORDER BY round, checker', [jobId])).rows;
}

const BRANCH = {
  handle: 'branch',
  nameAr: 'فرع',
  nameEn: 'Branch',
  fields: [{ key: 'city', type: 'text', labelAr: 'المدينة', labelEn: 'City', required: true }],
};

describe('an import that only makes drafts', () => {
  it('ends succeeded with a passing data check on file, no theme version, and nothing published', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('import-ok');
    const { job } = await kit.claimed(storeId, 'استورد المنتجات من الملف', 'import', ['theme', 'catalog']);
    const upload = door.attach(job.id, pdfSaying('menu.pdf', 'برجر لحم - 25 ريال\nشاورما دجاج - 18 ريال'));
    const gates = kit.gated.length;
    const engine = createFakeBuildEngine(
      [
        { do: 'call', tool: 'read_upload', body: { id: upload } },
        { do: 'call', tool: 'upsert_products', body: { products: [{ titleAr: 'برجر لحم', titleEn: 'Beef burger', priceMinor: '2500' }, { titleAr: 'شاورما دجاج', titleEn: 'Chicken shawarma', priceMinor: '1800' }] } },
        { do: 'call', tool: 'upsert_collections', body: { collections: [{ titleAr: 'الوجبات', titleEn: 'Meals' }] } },
        { do: 'finish', summary: 'imported two dishes from menu.pdf' },
      ],
      { toolsUrl: door.toolsUrl },
    );

    const result = await run.runner(engine).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'succeeded_data', drafts: 3 });
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.theme_changed, row.data_changed, row.result_theme_version_id, row.failure_reason]).toEqual(['succeeded', false, true, null, null]);
    expect(await checks(job.id)).toMatchObject([{ checker: 'data_check', round: 0, passed: true, theme_version_id: null, result: { passed: true, drafts: 3 } }]);
    expect(kit.gated).toHaveLength(gates);
    expect(await kit.versions.publishedId(storeId)).toBeUndefined();

    const events = await kit.jobs.events({ storeId, jobId: job.id });
    expect(events.filter((e) => e.kind === 'state').map((e) => `${String(e.payload['from'])}>${String(e.payload['to'])}`)).toEqual(['queued>running', 'running>gating', 'gating>succeeded']);
    expect(events.some((e) => e.kind === 'gate_result' && e.payload['checker'] === 'data_check' && e.payload['passed'] === true)).toBe(true);
    const drafts = await kit.h.td.admin.query('SELECT status FROM catalog_products WHERE store_id = $1 AND created_by_job = $2', [storeId, job.id]);
    expect(drafts.rows).toEqual([{ status: 'draft' }, { status: 'draft' }]);
  });

  it('is not enough to ask: a job that made no draft and no theme still fails as "nothing changed"', async () => {
    const { kit } = run;
    const storeId = await kit.store('import-none');
    const { job } = await kit.claimed(storeId, 'استورد', 'import', ['catalog']);
    const result = await run.runner(createFakeBuildEngine([{ do: 'finish', summary: 'read the file, found nothing to import' }])).run({ storeId, jobId: job.id });
    expect(result).toEqual({ outcome: 'failed', failureReason: 'nothing_changed' });
    expect(await checks(job.id)).toEqual([]);
  });
});

describe('a draft that breaks its schema', () => {
  /** An entry that was fine when made, then a type that asks for more than the entry holds. */
  const breaking = [
    { do: 'call', tool: 'define_content_type', body: BRANCH },
    { do: 'call', tool: 'upsert_entries', body: { type: 'branch', entries: [{ values: { city: { ar: 'جدة', en: 'Jeddah' } } }] } },
    { do: 'call', tool: 'define_content_type', body: { ...BRANCH, fields: [...BRANCH.fields, { key: 'phone', type: 'text', labelAr: 'الهاتف', labelEn: 'Phone', required: true }] } },
  ] as const;

  it('fails the job once the repairs are spent, and says which draft and why', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('import-bad');
    const { job } = await kit.claimed(storeId, 'استورد الفروع', 'import', ['content']);
    const engine = createFakeBuildEngine((input) => (input.mode === 'repair' ? [{ do: 'finish', summary: 'could not fix it' }] : [...breaking, { do: 'finish', summary: 'imported branches' }]), { toolsUrl: door.toolsUrl });

    const result = await run.runner(engine).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'failed', failureReason: 'design_rejected' });
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.failure_reason, row.repair_count, row.result_theme_version_id]).toEqual(['failed', 'design_rejected', 2, null]);
    const all = await checks(job.id);
    expect(all.map((c) => [c.checker, c.round, c.passed])).toEqual([['data_check', 0, false], ['data_check', 1, false], ['data_check', 2, false]]);
    const problem = all[0]?.result.problems?.[0];
    expect(problem).toMatchObject({ entity: 'content_entry', code: 'content.value_invalid' });
    // The repairs were told what to fix.
    expect(engine.runs.map((r) => r.mode)).toEqual(['import', 'repair', 'repair']);
    expect(engine.runs[1]?.instructions).toContain('content.value_invalid');
    // The job failed, so the draft it made goes with it (spec 12.2): the store shows nothing of it, and nothing was published.
    expect((await kit.h.td.admin.query('SELECT status FROM content_entries WHERE store_id = $1', [storeId])).rows).toEqual([]);
  });

  it('passes after a repair that fixes the draft, and the passing check is the repair\'s own round', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('import-fixed');
    const { job } = await kit.claimed(storeId, 'استورد الفروع', 'import', ['content']);
    // The repair takes the new required field back out of the type: the entry holds what the type asks again.
    const engine = createFakeBuildEngine(
      (input) => (input.mode === 'repair' ? [{ do: 'call', tool: 'define_content_type', body: BRANCH }, { do: 'finish', summary: 'dropped the phone' }] : [...breaking, { do: 'finish', summary: 'imported branches' }]),
      { toolsUrl: door.toolsUrl },
    );

    const result = await run.runner(engine).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'succeeded_data', drafts: 2 });
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.repair_count]).toEqual(['succeeded', 1]);
    expect((await checks(job.id)).map((c) => [c.round, c.passed])).toEqual([[0, false], [1, true]]);
  });
});
