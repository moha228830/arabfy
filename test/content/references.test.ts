// CNT-3: a reference from a content entry resolves to published things only. A
// product that is a draft (or archived, or has no variant), a draft collection, a
// draft entry, and anything of another store all read as empty in the theme.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { seedCollection, seedProduct } from '../themes/db-seed.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';
import { createContentKit, type ContentKit, type MerchantStore } from './kit.ts';

let kit: ContentKit;
let shop: MerchantStore;
let stranger: MerchantStore;
let pool: RenderPool;
let previousDatabase: string | undefined;

const ids: Record<string, string> = {};
const field = (key: string, type: string, extra: object = {}) => ({ key, type, labelAr: key, labelEn: key, ...extra });

async function featureWith(values: Readonly<Record<string, unknown>>, status = 'active'): Promise<string> {
  const r = await kit.content.createEntry(shop.actor, 'features', { status, values: { title: { en: 'F' }, ...values } });
  return r.id;
}

/** What the theme sees of the entry with this title: its fields as the storefront data reads them. */
async function seenBy(title: string): Promise<Readonly<Record<string, unknown>>> {
  const opened = await openPostgresStorefrontWith({ database: kit.h.td.name }, shop.id, 'en');
  try {
    const page = await opened.data.contentEntries('features', { page: 1, pageSize: 48 });
    const found = page.items.find((e) => e.fields['title'] === title);
    if (found === undefined) throw new Error(`no active entry titled ${title}`);
    return found.fields;
  } finally {
    await opened.close();
  }
}

beforeAll(async () => {
  kit = await createContentKit();
  shop = await kit.newStore();
  stranger = await kit.newStore();
  const store = shop.id;
  ids['live'] = (await seedProduct(kit.h.td, store, { handle: 'live', titleEn: 'Live oud' })).id;
  ids['draft'] = (await seedProduct(kit.h.td, store, { handle: 'draft', status: 'draft', titleEn: 'Draft oud' })).id;
  ids['archived'] = (await seedProduct(kit.h.td, store, { handle: 'archived', status: 'archived' })).id;
  ids['bare'] = (await seedProduct(kit.h.td, store, { handle: 'bare', variants: [] })).id;
  ids['foreign'] = (await seedProduct(kit.h.td, stranger.id, { handle: 'foreign', titleEn: 'Foreign' })).id;
  ids['coll'] = await seedCollection(kit.h.td, store, { handle: 'perfumes', productIds: [ids['live'] ?? ''] });
  ids['hiddenColl'] = await seedCollection(kit.h.td, store, { handle: 'secret', status: 'draft' });

  const made = await kit.content.createType(shop.actor, {
    handle: 'features',
    nameAr: 'مزايا',
    nameEn: 'Features',
    fields: [
      field('title', 'text'),
      field('product', 'product_ref'),
      field('collection', 'collection_ref'),
      field('related', 'list', { itemType: 'product_ref' }),
      field('partner', 'entry_ref', { refType: 'features' }),
    ],
  });
  expect(made.handle).toBe('features');

  previousDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = kit.h.td.name;
  pool = createRenderPool({ size: 1 });
  await pool.ready();
});

afterAll(async () => {
  await pool.close();
  if (previousDatabase === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = previousDatabase;
  await kit.close();
});

describe('CNT-3: references read as published things only', () => {
  it('a published product is there', async () => {
    await featureWith({ title: { en: 'with-live' }, product: ids['live'] });
    expect((await seenBy('with-live'))['product']).toEqual({ kind: 'product', handle: 'live' });
  });

  it('a draft product reads empty in the theme', async () => {
    await featureWith({ title: { en: 'with-draft' }, product: ids['draft'] });
    const seen = await seenBy('with-draft');
    expect(seen['product']).toBeUndefined();
    expect(Object.keys(seen)).toEqual(['title']);
  });

  it('an archived product, a product with no variant and another store\'s product read empty', async () => {
    for (const [name, id] of [['archived', ids['archived']], ['bare', ids['bare']], ['foreign', ids['foreign']]] as const) {
      await featureWith({ title: { en: `with-${name}` }, product: id });
      expect((await seenBy(`with-${name}`))['product'], name).toBeUndefined();
    }
  });

  it('a draft collection reads empty, a published one is there', async () => {
    await featureWith({ title: { en: 'with-colls' }, collection: ids['hiddenColl'] });
    await featureWith({ title: { en: 'with-coll' }, collection: ids['coll'] });
    expect((await seenBy('with-colls'))['collection']).toBeUndefined();
    expect((await seenBy('with-coll'))['collection']).toEqual({ kind: 'collection', handle: 'perfumes' });
  });

  it('a list keeps its published references and drops the rest', async () => {
    await featureWith({ title: { en: 'with-list' }, related: [ids['draft'], ids['live'], ids['archived']] });
    expect((await seenBy('with-list'))['related']).toEqual([{ kind: 'product', handle: 'live' }]);
  });

  it('a reference to another entry is there while that entry is active, and empty while it is a draft', async () => {
    const active = await featureWith({ title: { en: 'target-active' } });
    const draft = await featureWith({ title: { en: 'target-draft' } }, 'draft');
    await featureWith({ title: { en: 'with-active-entry' }, partner: active });
    await featureWith({ title: { en: 'with-draft-entry' }, partner: draft });
    expect((await seenBy('with-active-entry'))['partner']).toEqual({ kind: 'entry', type: 'features', id: active });
    expect((await seenBy('with-draft-entry'))['partner']).toBeUndefined();
  });

  it('follows the product: once it is unpublished the reference reads empty, and back again', async () => {
    await featureWith({ title: { en: 'follows' }, product: ids['live'] });
    expect((await seenBy('follows'))['product']).toEqual({ kind: 'product', handle: 'live' });
    await kit.h.td.admin.query("UPDATE catalog_products SET status = 'draft' WHERE id = $1", [ids['live']]);
    expect((await seenBy('follows'))['product']).toBeUndefined();
    await kit.h.td.admin.query("UPDATE catalog_products SET status = 'active' WHERE id = $1", [ids['live']]);
    expect((await seenBy('follows'))['product']).toEqual({ kind: 'product', handle: 'live' });
  });

  it('renders in the theme as nothing for a draft product and as the product for a live one', async () => {
    const files = themeWithSection('{% for f in content.features %}[{{ f.title }}:{{ f.product.title }}]{% endfor %}');
    const result = await pool.render(renderRequest(files, { locale: 'en', data: { kind: 'store', storeId: shop.id } }));
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    expect(result.html).toContain('[with-live:Live oud]');
    expect(result.html).toContain('[with-draft:]');
    expect(result.html).toContain('[with-foreign:]');
  });

  it('a reference is saved as written: the merchant may point at a product that is still a draft', async () => {
    const saved = await kit.content.createEntry(shop.actor, 'features', { values: { title: { en: 'saved-draft-ref' }, product: ids['draft'] } });
    expect(saved.values['product']).toBe(ids['draft']);
  });
});
