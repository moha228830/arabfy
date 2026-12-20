// BLD-11 (spec 12.5): the AI's data tools do exactly what a merchant's own screens do
// and no more. A job asked for by someone with only the theme scope cannot make a
// product; everything the AI makes is a draft marked with its job; it changes only
// drafts it made itself; it can never delete, publish, or touch what a person made;
// and what is refused is refused out loud and written to the audit trail under the
// job's name. Real Postgres, real use cases, real door.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '../../src/kernel/actor.ts';
import { AppError } from '../../src/kernel/errors.ts';
import { aiActorFor } from '../../src/modules/studio/application/tools/index.ts';
import { errorCodeOf, productsOf, startDataDoor, type DataDoor } from './support/data-door.ts';
import { addStore, createHarness, startJob, type Harness } from './jobs-kit.ts';

let h: Harness;
let door: DataDoor;
beforeAll(async () => {
  h = await createHarness();
  door = await startDataDoor(h.td, h.clock);
});
afterAll(async () => {
  await door.close();
  await h.td.drop();
});

interface Shop {
  readonly storeId: string;
  readonly owner: Actor;
  /** A published product the merchant made, with one variant. */
  readonly active: { readonly id: string; readonly handle: string };
  /** A draft the merchant made. */
  readonly draft: { readonly id: string };
}

async function shop(): Promise<Shop> {
  const storeId = await addStore(h, 'authz');
  const owner = door.owner(storeId);
  const make = async (titleEn: string, publish: boolean): Promise<{ id: string; handle: string }> => {
    const made = await door.catalog.createProduct(owner, { titleAr: 'منتج', titleEn });
    await door.catalog.generateVariants(owner, made.id, { priceMinor: '2500' });
    if (publish) await door.catalog.publishProduct(owner, made.id);
    return { id: made.id, handle: made.handle };
  };
  return { storeId, owner, active: await make('Merchant Burger', true), draft: await make('Merchant Draft', false) };
}

async function job(storeId: string, scopes: readonly ('theme' | 'catalog' | 'content')[]): Promise<{ jobId: string; token: string }> {
  const started = await startJob(h, storeId, { scopes: [...scopes], kind: 'import' });
  return { jobId: started.job.id, token: started.token };
}

const code = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
    return 'allowed';
  } catch (error) {
    return error instanceof AppError ? error.code : 'other';
  }
};

const rowOf = async (sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> => {
  const { rows } = await h.td.admin.query<Record<string, unknown>>(sql, params);
  return rows[0];
};
const count = async (table: string, storeId: string): Promise<number> => Number((await rowOf(`SELECT count(*)::int AS n FROM ${table} WHERE store_id = $1`, [storeId]))?.['n']);

async function auditRows(storeId: string): Promise<{ actor_kind: string; actor_id: string; action: string; outcome: string }[]> {
  await door.auditSettled();
  const r = await h.td.admin.query<{ actor_kind: string; actor_id: string; action: string; outcome: string }>(
    `SELECT actor_kind, actor_id, action, outcome FROM audit_log WHERE store_id = $1 AND actor_kind = 'ai_job' ORDER BY created_at, id`,
    [storeId],
  );
  return r.rows;
}

describe('who may use the data tools (BLD-11)', () => {
  it('refuses every data tool to a job whose requester held only the theme scope, and writes the refusals under the job', async () => {
    const s = await shop();
    const { jobId, token } = await job(s.storeId, ['theme']);
    const attempts: [string, unknown][] = [
      ['upsert_products', { products: [{ titleEn: 'Sneaky', priceMinor: '100' }] }],
      ['upsert_collections', { collections: [{ titleEn: 'Sneaky' }] }],
      ['define_content_type', { handle: 'faq', nameEn: 'FAQ', nameAr: 'أسئلة', fields: [] }],
      ['upsert_entries', { type: 'faq', entries: [{ values: {} }] }],
      ['upsert_pages', { pages: [{ handle: 'about', titleEn: 'About' }] }],
    ];
    const before = [await count('catalog_products', s.storeId), await count('catalog_collections', s.storeId), await count('content_types', s.storeId)];
    for (const [tool, body] of attempts) {
      const answer = await door.call(tool, token, body);
      expect([tool, answer.status, errorCodeOf(answer.json)]).toEqual([tool, 403, 'scope_missing']);
    }
    expect([await count('catalog_products', s.storeId), await count('catalog_collections', s.storeId), await count('content_types', s.storeId)]).toEqual(before);

    const rows = (await auditRows(s.storeId)).filter((r) => r.actor_id === jobId);
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.outcome === 'denied' && r.actor_kind === 'ai_job')).toBe(true);
    expect(rows.map((r) => r.action).toSorted()).toEqual(attempts.map(([tool]) => `TOOL ${tool}`).toSorted());
  });

  it('lets a catalog-scoped job make products and collections, but not content', async () => {
    const s = await shop();
    const { token } = await job(s.storeId, ['catalog']);
    expect((await door.call('upsert_products', token, { products: [{ titleEn: 'Tea', priceMinor: '900' }] })).status).toBe(200);
    expect((await door.call('upsert_collections', token, { collections: [{ titleEn: 'Hot drinks' }] })).status).toBe(200);
    expect((await door.call('upsert_pages', token, { pages: [{ handle: 'about', titleEn: 'About' }] })).status).toBe(403);
  });
});

describe('what the AI makes (BLD-11)', () => {
  it('is always a draft, marked with the job that made it, and audited as that job', async () => {
    const s = await shop();
    const { jobId, token } = await job(s.storeId, ['catalog', 'content']);

    const made = await door.call('upsert_products', token, {
      products: [{ titleAr: 'شاي', titleEn: 'Tea', descriptionEn: 'Hot', options: [{ nameAr: 'الحجم', nameEn: 'Size', valuesAr: ['صغير', 'كبير'], valuesEn: ['S', 'L'] }], priceMinor: '900' }],
    });
    expect(made.status).toBe(200);
    const product = productsOf(made.json)[0];
    expect(product).toMatchObject({ status: 'draft', variants: 2 });
    expect(await rowOf('SELECT status, created_by_job FROM catalog_products WHERE id = $1', [product?.id])).toEqual({ status: 'draft', created_by_job: jobId });
    expect((await rowOf('SELECT price_amount::text AS p FROM catalog_variants WHERE product_id = $1 LIMIT 1', [product?.id]))?.['p']).toBe('900');

    const collection = await door.call('upsert_collections', token, { collections: [{ titleEn: 'Hot drinks', productIds: [product?.id] }] });
    expect(collection.status).toBe(200);
    expect(await rowOf("SELECT status, created_by_job FROM catalog_collections WHERE title_en = 'Hot drinks' AND store_id = $1", [s.storeId])).toEqual({ status: 'draft', created_by_job: jobId });

    const type = await door.call('define_content_type', token, {
      handle: 'branch', nameAr: 'فرع', nameEn: 'Branch',
      fields: [{ key: 'city', type: 'text', labelAr: 'المدينة', labelEn: 'City', required: true }],
    });
    expect(type.status).toBe(200);
    const entries = await door.call('upsert_entries', token, { type: 'branch', entries: [{ values: { city: { ar: 'جدة', en: 'Jeddah' } } }] });
    expect(entries.status).toBe(200);
    expect(await rowOf("SELECT status, created_by_job FROM content_entries WHERE store_id = $1", [s.storeId])).toEqual({ status: 'draft', created_by_job: jobId });
    expect((await rowOf('SELECT created_by_job FROM content_types WHERE handle = $1 AND store_id = $2', ['branch', s.storeId]))?.['created_by_job']).toBe(jobId);

    const page = await door.call('upsert_pages', token, { pages: [{ handle: 'our-story', titleAr: 'قصتنا', titleEn: 'Our story', bodyEn: 'Hello', template: 'page' }] });
    expect(page.status).toBe(200);
    expect(await rowOf("SELECT status, created_by_job FROM content_pages WHERE handle = 'our-story' AND store_id = $1", [s.storeId])).toEqual({ status: 'draft', created_by_job: jobId });

    const rows = (await auditRows(s.storeId)).filter((r) => r.actor_id === jobId);
    expect(rows.map((r) => `${r.action}:${r.outcome}`)).toEqual(['TOOL upsert_products:ok', 'TOOL upsert_collections:ok', 'TOOL define_content_type:ok', 'TOOL upsert_entries:ok', 'TOOL upsert_pages:ok']);
  });

  it('can change what it made itself (price, text), while it is still a draft', async () => {
    const s = await shop();
    const { token } = await job(s.storeId, ['catalog']);
    const first = { products: productsOf((await door.call('upsert_products', token, { products: [{ titleEn: 'Coffee', priceMinor: '1000' }] })).json) };
    const id = first.products[0]?.id ?? '';
    const second = await door.call('upsert_products', token, { products: [{ id, titleEn: 'Coffee beans', priceMinor: '1200' }] });
    expect(second.status).toBe(200);
    expect(await rowOf('SELECT title_en FROM catalog_products WHERE id = $1', [id])).toEqual({ title_en: 'Coffee beans' });
    expect((await rowOf('SELECT price_amount::text AS p FROM catalog_variants WHERE product_id = $1', [id]))?.['p']).toBe('1200');
  });

  it('cannot write a row as anything but a draft, whatever is asked: the database says no', async () => {
    const s = await shop();
    const { jobId } = await job(s.storeId, ['catalog']);
    await expect(
      h.td.admin.query(
        `INSERT INTO catalog_products (store_id, id, handle, status, title_en, created_by_job) VALUES ($1, gen_random_uuid(), 'live-ai', 'active', 'x', $2)`,
        [s.storeId, jobId],
      ),
    ).rejects.toThrow(/ai_marker\.draft_only/u);
    await expect(h.td.admin.query('UPDATE catalog_products SET created_by_job = $2 WHERE id = $1', [s.active.id, jobId])).rejects.toThrow(/ai_marker\.immutable/u);
  });
});

describe('what the AI cannot touch (BLD-11)', () => {
  it('refuses to change a product a person made, published or draft, and the product stays as it was', async () => {
    const s = await shop();
    const { jobId, token } = await job(s.storeId, ['catalog']);
    for (const target of [s.active.id, s.draft.id]) {
      const answer = await door.call('upsert_products', token, { products: [{ id: target, titleEn: 'Hacked', priceMinor: '1' }] });
      expect([answer.status, errorCodeOf(answer.json)]).toEqual([403, 'actor.not_own_draft']);
    }
    expect(await rowOf('SELECT title_en, status FROM catalog_products WHERE id = $1', [s.active.id])).toEqual({ title_en: 'Merchant Burger', status: 'active' });
    expect(await rowOf('SELECT title_en, status FROM catalog_products WHERE id = $1', [s.draft.id])).toEqual({ title_en: 'Merchant Draft', status: 'draft' });
    expect((await rowOf('SELECT price_amount::text AS p FROM catalog_variants WHERE product_id = $1', [s.active.id]))?.['p']).toBe('2500');

    const rows = (await auditRows(s.storeId)).filter((r) => r.actor_id === jobId);
    expect(rows.map((r) => r.outcome)).toEqual(['denied', 'denied']);
  });

  it('refuses a product of another store like a product that is not there', async () => {
    const mine = await shop();
    const theirs = await shop();
    const { token } = await job(mine.storeId, ['catalog']);
    const answer = await door.call('upsert_products', token, { products: [{ id: theirs.active.id, titleEn: 'Hacked' }] });
    expect(answer.status).toBe(404);
    expect(await rowOf('SELECT title_en FROM catalog_products WHERE id = $1', [theirs.active.id])).toEqual({ title_en: 'Merchant Burger' });
  });

  it('refuses a body that tries to publish, delete or set what the tool does not take', async () => {
    const s = await shop();
    const { token } = await job(s.storeId, ['catalog', 'content']);
    for (const [tool, body] of [
      ['upsert_products', { products: [{ titleEn: 'X', status: 'active' }] }],
      ['upsert_products', { products: [{ id: s.draft.id, delete: true }] }],
      ['upsert_products', { delete: [s.active.id] }],
      ['upsert_collections', { collections: [{ titleEn: 'X', status: 'active' }] }],
      ['upsert_entries', { type: 'x', entries: [{ values: {}, status: 'active' }] }],
      ['upsert_pages', { pages: [{ handle: 'x', titleEn: 'X', status: 'active' }] }],
    ] as const) {
      const answer = await door.call(tool, token, body);
      expect([tool, answer.status, errorCodeOf(answer.json)]).toEqual([tool, 400, 'bad_request']);
    }
    expect(await rowOf('SELECT status FROM catalog_products WHERE id = $1', [s.active.id])).toEqual({ status: 'active' });
    expect(await rowOf('SELECT count(*)::int AS n FROM catalog_products WHERE store_id = $1', [s.storeId])).toEqual({ n: 2 });
  });

  it('has no tool to delete, publish, read orders or customers, or run SQL: such a call is refused and audited', async () => {
    const s = await shop();
    const { jobId, token } = await job(s.storeId, ['theme', 'catalog', 'content']);
    for (const tool of ['delete_product', 'delete_entry', 'publish_product', 'read_orders', 'read_customers', 'run_sql', 'update_settings']) {
      const answer = await door.call(tool, token, { id: s.active.id, sql: 'delete from catalog_products' });
      expect([tool, answer.status, errorCodeOf(answer.json)]).toEqual([tool, 404, 'not_found']);
    }
    expect(await count('catalog_products', s.storeId)).toBe(2);
    const refused = (await auditRows(s.storeId)).filter((r) => r.actor_id === jobId);
    expect(refused).toHaveLength(7);
    expect(refused.every((r) => r.outcome === 'denied')).toBe(true);
    expect(refused.map((r) => r.action)).toContain('TOOL delete_product');
  });

  it('refuses to redefine a content type, or change a page or an entry, that a person made', async () => {
    const s = await shop();
    await door.content.createType(s.owner, { handle: 'menu', nameAr: 'قائمة', nameEn: 'Menu', fields: [{ key: 'dish', type: 'text', labelAr: 'طبق', labelEn: 'Dish' }] });
    const entry = await door.content.createEntry(s.owner, 'menu', { values: { dish: { ar: 'كبسة', en: 'Kabsa' } }, status: 'active' });
    await door.content.createPage(s.owner, { handle: 'privacy', titleEn: 'Privacy', titleAr: 'الخصوصية', bodyEn: 'Ours', bodyAr: '', template: 'page' });
    const { token } = await job(s.storeId, ['content']);

    const type = await door.call('define_content_type', token, { handle: 'menu', nameEn: 'Hacked', nameAr: 'x', fields: [] });
    expect(type.status).toBe(403);
    const edit = await door.call('upsert_entries', token, { type: 'menu', entries: [{ id: entry.id, values: { dish: { en: 'Hacked' } } }] });
    expect([edit.status, errorCodeOf(edit.json)]).toEqual([403, 'actor.not_own_draft']);
    const page = await door.call('upsert_pages', token, { pages: [{ handle: 'privacy', titleEn: 'Hacked' }] });
    expect(page.status).toBe(403);
    await door.auditSettled();
    const coded = await h.td.admin.query<{ code: string }>("SELECT details->>'code' AS code FROM audit_log WHERE store_id = $1 AND actor_kind = 'ai_job' AND outcome = 'denied' AND action = 'TOOL upsert_entries'", [s.storeId]);
    expect(coded.rows).toEqual([{ code: 'actor.not_own_draft' }]);

    expect(await rowOf("SELECT name_en FROM content_types WHERE handle = 'menu' AND store_id = $1", [s.storeId])).toEqual({ name_en: 'Menu' });
    expect(await rowOf('SELECT status, field_values FROM content_entries WHERE id = $1', [entry.id])).toMatchObject({ status: 'active' });
    expect(await rowOf("SELECT title_en FROM content_pages WHERE handle = 'privacy' AND store_id = $1", [s.storeId])).toEqual({ title_en: 'Privacy' });
  });

  it('may add a new draft entry to a type a person made, marked as its own', async () => {
    const s = await shop();
    await door.content.createType(s.owner, { handle: 'menu', nameAr: 'قائمة', nameEn: 'Menu', fields: [{ key: 'dish', type: 'text', labelAr: 'طبق', labelEn: 'Dish' }] });
    const { jobId, token } = await job(s.storeId, ['content']);
    const made = await door.call('upsert_entries', token, { type: 'menu', entries: [{ values: { dish: { ar: 'مندي', en: 'Mandi' } } }] });
    expect(made.status).toBe(200);
    expect(await rowOf('SELECT status, created_by_job FROM content_entries WHERE store_id = $1', [s.storeId])).toEqual({ status: 'draft', created_by_job: jobId });
  });

  it('refuses a page handle the engine keeps for itself', async () => {
    const s = await shop();
    const { token } = await job(s.storeId, ['content']);
    const answer = await door.call('upsert_pages', token, { pages: [{ handle: 'cart', titleEn: 'Cart' }] });
    expect(answer.status).toBe(400);
    expect(errorCodeOf(answer.json)).toBe('content.page_handle_reserved');
  });

  it('is refused at the use cases themselves, not only at the door: an AI actor cannot delete, publish or read orders', async () => {
    const s = await shop();
    const { jobId } = await job(s.storeId, ['catalog', 'content']);
    const actor = aiActorFor({ jobId, storeId: s.storeId, accountId: 'a', scopes: ['catalog', 'content'] });
    const own = await door.catalog.createProduct(actor, { titleEn: 'Own draft' });
    expect(await code(() => door.catalog.publishProduct(actor, own.id))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.catalog.archiveProduct(actor, own.id))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.catalog.changeHandle(actor, own.id, 'sneaky'))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.catalog.updateProduct(actor, s.active.id, { titleEn: 'Hacked' }))).toBe('actor.not_own_draft');
    expect(await code(() => door.catalog.setStock(actor, { variantId: own.id, available: 5 }))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.content.deleteType(actor, 'anything'))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.content.deleteEntry(actor, 'anything', own.id))).toBe('actor.ai_not_allowed');
    expect(await code(() => door.content.listSubmissions(actor, {}))).toBe('actor.ai_not_allowed');
    expect(actor.scopes.has('read_orders')).toBe(false);
    expect(actor.scopes.has('read_customers')).toBe(false);
    expect(actor.scopes.has('write_settings')).toBe(false);
    expect(actor.kind).toBe('ai_job');
    expect(await rowOf('SELECT status FROM catalog_products WHERE id = $1', [own.id])).toEqual({ status: 'draft' });
  });
});

describe('a job that has ended', () => {
  it('cannot use the data tools: its token is gone', async () => {
    const s = await shop();
    const { jobId, token } = await job(s.storeId, ['catalog']);
    expect((await door.call('upsert_products', token, { products: [{ titleEn: 'Tea' }] })).status).toBe(200);
    expect((await h.jobs.cancel({ storeId: s.storeId, jobId })).ok).toBe(true);
    expect((await door.call('upsert_products', token, { products: [{ titleEn: 'Tea 2' }] })).status).toBe(401);
  });
});
