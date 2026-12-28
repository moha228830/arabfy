// The AI's draft products and pages as the approval window offers and approves them (spec 11.4.1), through the
// catalog's and the content's own operations. The modules are doubles here that keep their own rules (a product that
// is not sellable refuses); what is asked is which drafts are offered to whom and that a refusal does not stop the rest.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../../src/kernel/actor.ts';
import { AppError } from '../../../src/kernel/errors.ts';
import { createEditorFacts, createEditorSuggestions } from '../../../src/compose/theme-editor-extras.ts';
import { createPostgresStoreTimeZone } from '../../../src/modules/themes/infra/postgres-store-time-zone.ts';
import { ACCOUNT_A, STORE_A, actorOf } from '../../support/http-fixture.ts';
import { createTestDatabase, type TestDatabase } from '../../support/test-database.ts';
import { seedStore } from '../db-seed.ts';

const owner = actorOf('owner', ACCOUNT_A.id, STORE_A, ['read_products', 'write_products', 'read_content', 'write_content']);

interface Kit {
  readonly calls: string[];
  readonly suggestions: ReturnType<typeof createEditorSuggestions>;
}

function kit(): Kit {
  const calls: string[] = [];
  const products = new Map([
    ['p-ai', { id: 'p-ai', titleAr: 'كوب', titleEn: 'Mug', createdByJob: 'job-1' }],
    ['p-mine', { id: 'p-mine', titleAr: 'صحن', titleEn: 'Plate', createdByJob: undefined }],
    ['p-bad', { id: 'p-bad', titleAr: 'ناقص', titleEn: 'Broken', createdByJob: 'job-1' }],
  ]);
  const suggestions = createEditorSuggestions({
    catalog: {
      listProducts: (_actor, input) => {
        calls.push(`list:${input.status ?? ''}`);
        return Promise.resolve({ items: [...products.keys()].map((id) => ({ id })) });
      },
      getProduct: (_actor, id) => {
        const product = products.get(id);
        return product === undefined ? Promise.reject(new AppError('not_found', 'catalog.product_not_found')) : Promise.resolve(product);
      },
      publishProduct: (_actor, id) => {
        calls.push(`publish:${id}`);
        return id === 'p-bad' ? Promise.reject(new AppError('invalid', 'catalog.product_needs_variant')) : Promise.resolve(undefined);
      },
    },
    content: {
      listAiDraftPages: () => Promise.resolve([{ handle: 'about', titleAr: 'من نحن', titleEn: 'About' }]),
      updatePage: (_actor, handle, input) => {
        calls.push(`page:${handle}:${input.status ?? ''}`);
        return handle === 'gone' ? Promise.reject(new AppError('not_found', 'content.page_not_found')) : Promise.resolve(undefined);
      },
    },
  });
  return { calls, suggestions };
}

describe('listing', () => {
  it('offers the drafts the AI made, never the ones the merchant made himself', async () => {
    const { suggestions } = kit();
    const listed = await suggestions.list(owner);
    expect(listed.products.map((p) => p.id)).toEqual(['p-ai', 'p-bad']);
    expect(listed.pages.map((p) => p.handle)).toEqual(['about']);
  });

  it('offers a member only what he may approve: a theme-only member sees none', async () => {
    const { suggestions } = kit();
    const theme: Actor = actorOf('staff', ACCOUNT_A.id, STORE_A, scopesOfGroups(['theme']));
    expect(await suggestions.list(theme)).toEqual({ products: [], pages: [] });
    const catalog: Actor = actorOf('staff', ACCOUNT_A.id, STORE_A, scopesOfGroups(['catalog']));
    const listed = await suggestions.list(catalog);
    expect(listed.products).toHaveLength(2);
    expect(listed.pages).toEqual([]);
  });
});

describe('approving', () => {
  it('publishes each through its module and counts the one that refuses without stopping the rest', async () => {
    const { suggestions, calls } = kit();
    const done = await suggestions.approve(owner, { products: ['p-bad', 'p-ai'], pages: ['gone', 'about'] });
    expect(done).toEqual({ products: 1, pages: 1, failed: 2 });
    expect(calls).toEqual(['publish:p-bad', 'publish:p-ai', 'page:gone:active', 'page:about:active']);
  });

  it('lets an error that is not a refusal through, so a broken module is not hidden as a count', async () => {
    const suggestions = createEditorSuggestions({
      catalog: { listProducts: () => Promise.reject(new Error('x')), getProduct: () => Promise.reject(new Error('x')), publishProduct: () => Promise.reject(new Error('database down')) },
      content: { listAiDraftPages: () => Promise.resolve([]), updatePage: () => Promise.resolve(undefined) },
    });
    await expect(suggestions.approve(owner, { products: ['a'], pages: [] })).rejects.toThrow('database down');
  });
});

describe('the store clock', () => {
  let td: TestDatabase;
  beforeAll(async () => {
    td = await createTestDatabase();
  });
  afterAll(async () => {
    await td.drop();
  });

  it('is the zone of the store currency, so a store in Riyadh reads its history in Riyadh, and names members by the identity module', async () => {
    const riyadh = await seedStore(td, 'riyadh-shop');
    const cairo = await seedStore(td, 'cairo-shop');
    // The store's own row says its currency (the profile's copy is the page's text), and the clock follows it.
    await td.admin.query("UPDATE stores SET currency = 'SAR' WHERE id = $1", [riyadh.id]);
    await td.admin.query("UPDATE stores SET currency = 'EGP' WHERE id = $1", [cairo.id]);
    const facts = createEditorFacts({ timeZone: createPostgresStoreTimeZone(td.db), emailsOf: (ids) => Promise.resolve(new Map(ids.map((id) => [id, `${id}@x.test`]))) });
    expect(await facts.timeZone(riyadh.id)).toBe('Asia/Riyadh');
    expect(await facts.timeZone(cairo.id)).toBe('Africa/Cairo');
    expect(await facts.labels(riyadh.id, ['a'])).toEqual(new Map([['a', 'a@x.test']]));
  });
});
