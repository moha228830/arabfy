// A failed build job takes its untouched drafts with it (spec 12.2). The job's theme is thrown away when it fails;
// its products, collections and content drafts must go too, or the next build makes its own beside them and the
// merchant's list shows every item twice. Only what no person has touched goes: a draft somebody edited or
// published, or put into a collection of their own, stays exactly as it is. A succeeded job keeps everything.
// Real runner, real Postgres, the real catalog and content use cases; the engine is the scripted one.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '../../src/kernel/ids.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { dropFailedDrafts, reportOf } from '../../src/modules/studio/infra/drop-failed-drafts-cli.ts';
import { createJobDataCheck } from '../../src/modules/studio/application/data/job-data-check.ts';
import { createJobDraftCleaner } from '../../src/modules/studio/application/data/job-draft-cleaner.ts';
import { aiActorFor, aiCleanerFor } from '../../src/modules/studio/application/tools/ai-actor.ts';
import { ACCOUNT_ID, rawJob } from './jobs-kit.ts';
import { OWNER } from './runner-kit.ts';
import { createDataRun, type DataRun } from './support/data-run.ts';

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });

let run: DataRun;
beforeAll(async () => {
  run = await createDataRun();
});
afterAll(async () => {
  await run.close();
});

const cleaner = (): ReturnType<typeof createJobDraftCleaner> => createJobDraftCleaner({ jobs: run.kit.jobs, catalog: run.door.catalog, content: run.door.content });

const TABLES = ['catalog_products', 'catalog_collections', 'content_types', 'content_entries', 'content_pages'] as const;
type Table = (typeof TABLES)[number];

/** How many rows of each kind a store holds (as the superuser, past row level security). */
async function held(storeId: string): Promise<Record<Table, number>> {
  const count = async (table: Table): Promise<number> => Number((await run.kit.h.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE store_id = $1`, [storeId])).rows[0]?.n);
  return {
    catalog_products: await count('catalog_products'),
    catalog_collections: await count('catalog_collections'),
    content_types: await count('content_types'),
    content_entries: await count('content_entries'),
    content_pages: await count('content_pages'),
  };
}

const byText = (a: string | null, b: string | null): number => String(a).localeCompare(String(b));
const NOTHING = { catalog_products: 0, catalog_collections: 0, content_types: 0, content_entries: 0, content_pages: 0 };
const ONE_OF_EACH = { catalog_products: 2, catalog_collections: 1, content_types: 1, content_entries: 1, content_pages: 1 };

/** What a job makes: two products with a price, a collection holding both, a content type with an entry, and a page. */
async function makeDrafts(storeId: string, jobId: string): Promise<{ readonly products: readonly string[]; readonly collection: string }> {
  const ai = aiActorFor({ jobId, storeId, accountId: ACCOUNT_ID, scopes: ['catalog', 'content'] });
  const { catalog, content } = run.door;
  const products: string[] = [];
  for (const title of ['Denim jacket', 'Linen shirt']) {
    const made = await catalog.createProduct(ai, { titleAr: 'جاكيت جينز', titleEn: title });
    await catalog.generateVariants(ai, made.id, { priceMinor: '12000' });
    products.push(made.id);
  }
  const collection = await catalog.createCollection(ai, { titleAr: 'ملابس', titleEn: `Clothes ${jobId.slice(-8)}` });
  await catalog.setCollectionProducts(ai, collection.id, products);
  await content.createType(ai, { handle: `branch_${jobId.slice(-8)}`, nameAr: 'فرع', nameEn: 'Branch', fields: [{ key: 'city', type: 'text', labelAr: 'المدينة', labelEn: 'City' }] });
  await content.createEntry(ai, `branch_${jobId.slice(-8)}`, { values: { city: { ar: 'جدة', en: 'Jeddah' } } });
  await content.createPage(ai, { handle: `faq-${jobId.slice(-8)}`, titleAr: 'الأسئلة', titleEn: 'FAQ' });
  return { products, collection: collection.id };
}

/** A claimed job that made its drafts and then ended `failed`, as a worker would end it. */
async function failedJob(label: string): Promise<{ readonly storeId: string; readonly jobId: string; readonly made: Awaited<ReturnType<typeof makeDrafts>> }> {
  const { kit } = run;
  const storeId = await kit.store(label);
  const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog', 'content']);
  const made = await makeDrafts(storeId, job.id);
  const moved = await kit.jobs.transition({ storeId, jobId: job.id, from: 'running', to: 'failed', reason: 'fatal', owner: OWNER, failureReason: 'engine_error' });
  expect(moved.ok).toBe(true);
  return { storeId, jobId: job.id, made };
}

describe('a failed job takes its untouched drafts with it', () => {
  it('removes its products, collections and content, and nothing that is the merchant\'s or another job\'s', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('sweep');
    // An earlier job that ended badly and was never cleaned (it stands for any other job's drafts), and the merchant's own product.
    const earlier = await kit.claimed(storeId, 'متجر آخر', 'build', ['theme', 'catalog', 'content']);
    await makeDrafts(storeId, earlier.job.id);
    await kit.jobs.transition({ storeId, jobId: earlier.job.id, from: 'running', to: 'failed', reason: 'fatal', owner: OWNER, failureReason: 'engine_error' });
    const merchant = await door.catalog.createProduct(door.owner(storeId), { titleAr: 'كوب', titleEn: 'Mug' });
    const mine = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog', 'content']);
    await makeDrafts(storeId, mine.job.id);
    const before = await held(storeId);
    await kit.jobs.transition({ storeId, jobId: mine.job.id, from: 'running', to: 'failed', reason: 'fatal', owner: OWNER, failureReason: 'engine_error' });

    const done = await cleaner().dropUntouched({ storeId, jobId: mine.job.id });

    // Two products, one collection, one type, one entry and one page of this job.
    expect(done).toMatchObject({ removed: 6, kept: 0 });
    expect(await held(storeId)).toEqual({ catalog_products: before.catalog_products - 2, catalog_collections: before.catalog_collections - 1, content_types: before.content_types - 1, content_entries: before.content_entries - 1, content_pages: before.content_pages - 1 });
    const left = await kit.h.td.admin.query<{ id: string; created_by_job: string | null }>('SELECT id, created_by_job FROM catalog_products WHERE store_id = $1', [storeId]);
    expect(left.rows.map((r) => r.created_by_job).toSorted(byText)).toEqual([null, earlier.job.id, earlier.job.id].toSorted(byText));
    expect(left.rows.some((r) => r.id === merchant.id)).toBe(true);
    // The variants and collection links of what went are gone with it, not orphaned.
    const orphans = await kit.h.td.admin.query('SELECT 1 FROM catalog_variants v WHERE v.store_id = $1 AND NOT EXISTS (SELECT 1 FROM catalog_products p WHERE p.store_id = v.store_id AND p.id = v.product_id)', [storeId]);
    expect(orphans.rows).toEqual([]);
  });

  it('keeps a draft the merchant edited, and one the merchant published, and what hangs from them', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('touched');
    const [edited, published] = made.products;
    if (edited === undefined || published === undefined) throw new Error('two products were made');
    await door.catalog.updateProduct(door.owner(storeId), edited, { titleEn: 'Denim jacket (my wording)' });
    await door.catalog.publishProduct(door.owner(storeId), published);

    const done = await cleaner().dropUntouched({ storeId, jobId });

    // Both products stay. The job's collection, which nobody touched, goes; its links go with it, the products stay.
    expect(done?.byKind.products).toEqual({ removed: 0, kept: 2 });
    const rows = await kit.h.td.admin.query<{ id: string; status: string; title_en: string }>('SELECT id, status, title_en FROM catalog_products WHERE store_id = $1 ORDER BY title_en', [storeId]);
    expect(rows.rows.map((r) => [r.status, r.title_en])).toEqual([['draft', 'Denim jacket (my wording)'], ['active', 'Linen shirt']]);
    const variants = await kit.h.td.admin.query('SELECT 1 FROM catalog_variants WHERE store_id = $1', [storeId]);
    expect(variants.rows).toHaveLength(2);
    // The plain draft content goes; nothing the merchant did is lost.
    expect((await held(storeId)).content_entries).toBe(0);
  });

  it('keeps a draft the merchant touched in any way: a collection edit, an entry edit, a page they published', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('touched-others');
    const owner = door.owner(storeId);
    await door.catalog.updateCollection(owner, made.collection, { titleEn: 'My clothes' });
    const handle = `branch_${jobId.slice(-8)}`;
    const entry = (await door.content.listEntries(owner, handle, {})).items[0];
    if (entry === undefined) throw new Error('the job made an entry');
    await door.content.updateEntry(owner, handle, entry.id, { values: { city: { ar: 'الرياض', en: 'Riyadh' } } });
    await door.content.updatePage(owner, `faq-${jobId.slice(-8)}`, { status: 'active' });

    const done = await cleaner().dropUntouched({ storeId, jobId });

    // Everything stays: the edited collection keeps the products it holds, the edited entry keeps its type, the page is live.
    expect(done).toMatchObject({ removed: 0, kept: 6 });
    expect(await held(storeId)).toEqual(ONE_OF_EACH);
    expect((await kit.h.td.admin.query<{ title_en: string }>('SELECT title_en FROM catalog_collections WHERE store_id = $1', [storeId])).rows).toEqual([{ title_en: 'My clothes' }]);
  });

  it('keeps a product the merchant put into a collection of their own, and a type the merchant added an entry to', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('referenced');
    const owner = door.owner(storeId);
    const mine = await door.catalog.createCollection(owner, { titleEn: 'Best sellers' });
    const [first] = made.products;
    if (first === undefined) throw new Error('a product was made');
    await door.catalog.setCollectionProducts(owner, mine.id, [first]);
    await door.content.createEntry(owner, `branch_${jobId.slice(-8)}`, { values: { city: { ar: 'مكة', en: 'Makkah' } } });

    await cleaner().dropUntouched({ storeId, jobId });

    const rows = await kit.h.td.admin.query<{ id: string }>('SELECT id FROM catalog_products WHERE store_id = $1', [storeId]);
    expect(rows.rows.map((r) => r.id)).toEqual([first]);
    // The merchant's collection still holds it; the job's own collection is gone; the type stays with the merchant's entry.
    const links = await kit.h.td.admin.query('SELECT 1 FROM catalog_collection_products WHERE store_id = $1 AND collection_id = $2 AND product_id = $3', [storeId, mine.id, first]);
    expect(links.rows).toHaveLength(1);
    const held2 = await held(storeId);
    expect([held2.catalog_collections, held2.content_types, held2.content_entries]).toEqual([1, 1, 1]);
  });

  it('keeps a product a stock level names', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('stocked');
    const [stocked] = made.products;
    if (stocked === undefined) throw new Error('a product was made');
    const variant = (await door.catalog.getProduct(door.owner(storeId), stocked)).variants[0];
    if (variant === undefined) throw new Error('the product has a variant');
    await kit.h.td.admin.query("INSERT INTO locations (store_id, id, name, is_default, created_at) VALUES ($1, $2, 'Main', true, now())", [storeId, newId()]);
    await door.catalog.setStock(door.owner(storeId), { variantId: variant.id, available: 5 });

    await cleaner().dropUntouched({ storeId, jobId });

    expect((await kit.h.td.admin.query<{ id: string }>('SELECT id FROM catalog_products WHERE store_id = $1', [storeId])).rows.map((r) => r.id)).toEqual([stocked]);
  });
});

describe('what else names a draft keeps it', () => {
  it('keeps a product an old address redirects to', async () => {
    const { kit } = run;
    const { storeId, jobId, made } = await failedJob('redirected');
    const [named] = made.products;
    if (named === undefined) throw new Error('a product was made');
    // Written past the application, so nothing marks the product as touched: only the reference itself can save it.
    await kit.h.td.admin.query('INSERT INTO catalog_product_redirects (store_id, old_handle, product_id, created_at) VALUES ($1, $2, $3, now())', [storeId, 'old-jacket', named]);

    const done = await cleaner().dropUntouched({ storeId, jobId });

    expect(done?.byKind.products).toEqual({ removed: 1, kept: 1 });
    expect((await kit.h.td.admin.query<{ id: string }>('SELECT id FROM catalog_products WHERE store_id = $1', [storeId])).rows.map((r) => r.id)).toEqual([named]);
  });

  it('keeps a product another entry of the store holds in a field, and an entry another entry holds', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('held-in-field');
    const owner = door.owner(storeId);
    const [held1] = made.products;
    if (held1 === undefined) throw new Error('a product was made');
    await door.content.createType(owner, { handle: 'featured', nameEn: 'Featured', nameAr: 'مميز', fields: [{ key: 'item', type: 'product_ref', labelEn: 'Item', labelAr: 'منتج' }] });
    await door.content.createEntry(owner, 'featured', { values: { item: held1 } });

    const done = await cleaner().dropUntouched({ storeId, jobId });

    expect(done?.byKind.products).toEqual({ removed: 1, kept: 1 });
    expect((await kit.h.td.admin.query<{ id: string }>('SELECT id FROM catalog_products WHERE store_id = $1', [storeId])).rows.map((r) => r.id)).toEqual([held1]);
  });
});

describe('a job that did not fail keeps its drafts', () => {
  it('does nothing for a running job, a succeeded one, or one that is unknown', async () => {
    const { kit } = run;
    const storeId = await kit.store('running');
    const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog', 'content']);
    await makeDrafts(storeId, job.id);

    expect(await cleaner().dropUntouched({ storeId, jobId: job.id })).toBeUndefined();
    expect(await cleaner().dropUntouched({ storeId, jobId: newId() })).toBeUndefined();
    expect(await held(storeId)).toEqual(ONE_OF_EACH);
  });

  it('a build that makes drafts and succeeds leaves every one of them', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('succeeds');
    const { job } = await kit.claimed(storeId, 'استورد المنتجات', 'import', ['theme', 'catalog']);
    const engine = createFakeBuildEngine(
      [
        { do: 'call', tool: 'upsert_products', body: { products: [{ titleAr: 'برجر', titleEn: 'Burger', priceMinor: '2500' }] } },
        { do: 'finish', summary: 'imported' },
      ],
      { toolsUrl: door.toolsUrl },
    );

    const result = await run.runner(engine).run({ storeId, jobId: job.id });

    expect(result.outcome).toBe('succeeded_data');
    expect((await held(storeId)).catalog_products).toBe(1);
  });
});

const makesDraftsThenFails = (door: DataRun['door']): ReturnType<typeof createFakeBuildEngine> =>
  createFakeBuildEngine(
    [
      { do: 'call', tool: 'upsert_products', body: { products: [{ titleAr: 'جاكيت جينز', titleEn: 'Denim jacket', priceMinor: '12000' }] } },
      { do: 'call', tool: 'upsert_collections', body: { collections: [{ titleAr: 'ملابس', titleEn: 'Clothes' }] } },
      { do: 'fail', cause: 'provider', retryable: false, message: 'the model provider refused the request (400)' },
    ],
    { toolsUrl: door.toolsUrl },
  );

describe('the runner on a job that fails', () => {
  it('ends the job failed and removes the drafts it made before failing', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('runner-fail');
    const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog']);

    const result = await run.runner(makesDraftsThenFails(door)).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'failed', failureReason: 'provider_unavailable' });
    expect((await rawJob(kit.h, storeId, job.id)).state).toBe('failed');
    expect(await held(storeId)).toEqual(NOTHING);
    expect(kit.logs.some((line) => line.startsWith(`runner.drafts_dropped job=${job.id} removed=2 kept=0`))).toBe(true);
  });

  it('still ends failed, with its own reason, when the clean-up throws; the drafts stay and the line says why', async () => {
    const { kit, door } = run;
    const storeId = await kit.store('runner-throws');
    const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog']);
    const broken = { dropUntouched: () => Promise.reject(new Error('the database went away')) };

    const result = await kit.runner(makesDraftsThenFails(door), { data: createJobDataCheck({ catalog: door.catalog, content: door.content }), cleaner: broken }).run({ storeId, jobId: job.id });

    expect(result).toEqual({ outcome: 'failed', failureReason: 'provider_unavailable' });
    const row = await rawJob(kit.h, storeId, job.id);
    expect([row.state, row.failure_reason]).toEqual(['failed', 'provider_unavailable']);
    expect((await held(storeId)).catalog_products).toBe(1);
    expect(kit.logs.some((line) => line.startsWith(`runner.drafts_drop_failed job=${job.id}`) && line.includes('the database went away'))).toBe(true);
  });

  it('a job the merchant stops takes its untouched drafts too, because it keeps no work either', async () => {
    const { kit } = run;
    const storeId = await kit.store('runner-stop');
    const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog', 'content']);
    await makeDrafts(storeId, job.id);
    const runner = run.runner(createFakeBuildEngine([]));

    const cancelled = await runner.cancel({ storeId, jobId: job.id });

    expect(cancelled.ok).toBe(true);
    expect(await held(storeId)).toEqual(NOTHING);
  });
});

describe('only the job itself may ask, and only in its own store', () => {
  it('refuses a person and another job, in both modules', async () => {
    const { door } = run;
    const { storeId, jobId } = await failedJob('refused');
    const stranger = aiCleanerFor({ id: newId(), storeId });
    for (const actor of [door.owner(storeId), stranger]) {
      await expect(door.catalog.dropJobDrafts(actor, jobId)).rejects.toMatchObject({ kind: 'forbidden', code: 'actor.not_own_draft' });
      await expect(door.content.dropJobDrafts(actor, jobId)).rejects.toMatchObject({ kind: 'forbidden', code: 'actor.not_own_draft' });
    }
    expect(await held(storeId)).toEqual(ONE_OF_EACH);
  });

  it('a clean-up for store A never touches store B, even when it names a job of store B', async () => {
    const { door } = run;
    const a = await failedJob('tenant-a');
    const b = await failedJob('tenant-b');

    // A's own clean-up leaves B alone.
    await cleaner().dropUntouched({ storeId: a.storeId, jobId: a.jobId });
    expect(await held(a.storeId)).toEqual(NOTHING);
    expect(await held(b.storeId)).toEqual(ONE_OF_EACH);

    // Store A's job asking about store B's job id reaches nothing: row level security shows it no row of B's.
    const fromA = aiCleanerFor({ id: b.jobId, storeId: a.storeId });
    expect(await door.catalog.dropJobDrafts(fromA, b.jobId)).toEqual({ removed: { products: 0, collections: 0 }, kept: { products: 0, collections: 0 } });
    expect(await door.content.dropJobDrafts(fromA, b.jobId)).toEqual({ removed: { types: 0, entries: 0, pages: 0 }, kept: { types: 0, entries: 0, pages: 0 } });
    expect(await held(b.storeId)).toEqual(ONE_OF_EACH);
  });
});

describe('the one-off for jobs that failed before this existed', () => {
  it('refuses a job that is not failed and changes nothing', async () => {
    const { kit } = run;
    const storeId = await kit.store('cli-running');
    const { job } = await kit.claimed(storeId, 'متجر ملابس', 'build', ['theme', 'catalog', 'content']);
    await makeDrafts(storeId, job.id);

    const outcome = await dropFailedDrafts(kit.h.td.db, job.id);

    expect(outcome).toEqual({ kind: 'not_failed', state: 'running' });
    expect(reportOf(outcome)).toContain('refused');
    expect(await held(storeId)).toEqual(ONE_OF_EACH);
    expect(await dropFailedDrafts(kit.h.td.db, newId())).toEqual({ kind: 'unknown_job' });
    expect(await dropFailedDrafts(kit.h.td.db, 'not-a-uuid')).toEqual({ kind: 'unknown_job' });
  });

  it('on a failed job removes only the drafts nobody touched, and prints counts and nothing else', async () => {
    const { kit, door } = run;
    const { storeId, jobId, made } = await failedJob('cli-failed');
    const [edited] = made.products;
    if (edited === undefined) throw new Error('a product was made');
    await door.catalog.updateProduct(door.owner(storeId), edited, { titleEn: 'My jacket' });
    const bystander = await failedJob('cli-bystander');

    const outcome = await dropFailedDrafts(kit.h.td.db, jobId);

    expect(outcome.kind).toBe('done');
    // The edited product stays; the job's collection, type, entry and page nobody touched go, and so does its other product.
    expect(await held(storeId)).toEqual({ catalog_products: 1, catalog_collections: 0, content_types: 0, content_entries: 0, content_pages: 0 });
    expect(await held(bystander.storeId)).toEqual(ONE_OF_EACH);
    const line = reportOf(outcome);
    expect(line).toBe('removed=5 kept=1 (products removed=1 kept=1, collections removed=1 kept=0, types removed=1 kept=0, entries removed=1 kept=0, pages removed=1 kept=0)');
    expect(line).not.toContain(jobId);
    expect(line).not.toContain('My jacket');
  });
});
