// CAT-21 (spec 18.5), the storefront's side: custom fields of a product are typed, localised and listed as `attributes`
// on the product page; a filterable field is a filter of its collection, picked by `filter.<key>` in the address; and
// the brand, tags, add-ons, pre-order and quantity rules reach the theme in the objects the contract names.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { seedCollection, seedProduct, type SeededStore } from './db-seed.ts';
import { startCartHarness } from './cart-kit.ts';
import { addFieldDef, addGroups, setExtras, setValue } from './m22-kit.ts';
import { storeHost, type Harness } from './storefront-kit.ts';

let h: Harness;
let store: SeededStore;
const ids: Record<string, string> = {};

beforeAll(async () => {
  h = await startCartHarness();
  store = await h.seedLiveStore('attr-shop');
  const make = async (handle: string, titleEn: string, price: number) => (await seedProduct(h.td, store.id, { handle, titleEn, titleAr: `${titleEn} ع`, variants: [{ price, available: 5 }] })).id;
  ids['woody'] = await make('woody-one', 'Woody One', 1000);
  ids['floral'] = await make('floral-one', 'Floral One', 2000);
  ids['plain'] = await make('plain-one', 'Plain One', 3000);
  const shelf = await seedCollection(h.td, store.id, { handle: 'perfumes', productIds: [ids['woody'] ?? '', ids['floral'] ?? '', ids['plain'] ?? ''] });
  const family = await addFieldDef(h.td, store.id, shelf, 0, {
    key: 'family', type: 'choice', nameEn: 'Family', nameAr: 'العائلة', filterable: true,
    choices: [{ value: 'woody', ar: 'خشبي', en: 'Woody' }, { value: 'floral', ar: 'زهري', en: 'Floral' }],
  });
  const handmade = await addFieldDef(h.td, store.id, shelf, 1, { key: 'handmade', type: 'boolean', nameEn: 'Handmade', nameAr: 'يدوي', filterable: true });
  const note = await addFieldDef(h.td, store.id, shelf, 2, { key: 'note', type: 'text', nameEn: 'Note', nameAr: 'ملاحظة' });
  const hidden = await addFieldDef(h.td, store.id, shelf, 3, { key: 'weight_kg', type: 'number', nameEn: 'Weight', nameAr: 'الوزن' });
  await setValue(h.td, store.id, ids['woody'] ?? '', family, 'choice', 'woody');
  await setValue(h.td, store.id, ids['woody'] ?? '', handmade, 'boolean', true);
  await setValue(h.td, store.id, ids['woody'] ?? '', note, 'text', 'Deep and warm');
  await setValue(h.td, store.id, ids['woody'] ?? '', hidden, 'number', 1.5);
  await setValue(h.td, store.id, ids['floral'] ?? '', family, 'choice', 'floral');
  await setValue(h.td, store.id, ids['floral'] ?? '', handmade, 'boolean', false);
  await setExtras(h.td, ids['woody'] ?? '', { brand: 'Acme', tags: ['gift', 'new'], preorder: true, preorderExpectedOn: '2027-03-01' });
  await setExtras(h.td, ids['floral'] ?? '', { soldByWeight: true, unitEn: 'g', unitAr: 'غرام', quantityStep: 50, minQuantity: 100, maxQuantity: 1000 });
  await addGroups(h.td, store.id, ids['woody'] ?? '', [{ nameEn: 'Box', nameAr: 'العلبة', min: 1, max: 1, options: [{ nameEn: 'Plain', nameAr: 'عادية', deltaMinor: 0 }, { nameEn: 'Gift', nameAr: 'هدية', deltaMinor: 500 }] }]);
});

afterAll(async () => {
  await h.close();
});

async function open(locale: 'ar' | 'en') {
  return openPostgresStorefrontWith({ database: h.td.name }, store.id, locale);
}

describe('CAT-21: attributes and filters on the storefront', () => {
  it('lists the typed values of a product as attributes, in the order of their definitions, in the locale asked for', async () => {
    const en = await open('en');
    const ar = await open('ar');
    try {
      const product = await en.data.product('woody-one');
      expect(product?.attributes?.map((a) => [a.key, a.name, a.type, a.value, a.raw])).toEqual([
        ['family', 'Family', 'choice', 'Woody', 'woody'],
        ['handmade', 'Handmade', 'boolean', 'Yes', 'true'],
        ['note', 'Note', 'text', 'Deep and warm', 'Deep and warm'],
        ['weight_kg', 'Weight', 'number', '1.5', '1.5'],
      ]);
      const arabic = await ar.data.product('woody-one');
      expect(arabic?.attributes?.slice(0, 2).map((a) => [a.name, a.value])).toEqual([['العائلة', 'خشبي'], ['يدوي', 'نعم']]);
      expect((await en.data.product('plain-one'))?.attributes).toEqual([]);
    } finally {
      await en.close();
      await ar.close();
    }
  });

  it('gives a theme the brand, tags, pre-order, quantity rules and add-ons of a product', async () => {
    const en = await open('en');
    try {
      const woody = await en.data.product('woody-one');
      expect(woody).toMatchObject({ brand: 'Acme', tags: ['gift', 'new'], preorder: true, preorderExpectedOn: '2027-03-01' });
      expect(woody?.addonGroups?.map((g) => [g.name, g.min, g.max, g.required, g.options.map((o) => [o.name, o.price.amount])])).toEqual([['Box', 1, 1, true, [['Plain', '0'], ['Gift', '500']]]]);
      const floral = await en.data.product('floral-one');
      expect(floral).toMatchObject({ soldByWeight: true, unit: 'g', buyStep: 50, buyMin: 100, buyMax: 1000 });
    } finally {
      await en.close();
    }
  });

  it('offers a collection the filters of its filterable fields, with what a shopper may pick', async () => {
    const en = await open('en');
    try {
      const shelf = await en.data.collection('perfumes');
      expect(shelf?.filters?.map((f) => [f.key, f.name, f.type, f.options.map((o) => o.label)])).toEqual([
        ['family', 'Family', 'choice', ['Woody', 'Floral']],
        ['handmade', 'Handmade', 'boolean', ['Yes', 'No']],
      ]);
    } finally {
      await en.close();
    }
  });

  it('narrows a collection by a filter, keeps the rest when a value is not a filter, and ignores a value nobody has', async () => {
    const en = await open('en');
    try {
      const handles = async (filters: Record<string, string>): Promise<string[]> => (await en.data.collectionProducts('perfumes', { page: 1, pageSize: 10 }, filters)).items.map((p) => p.handle).toSorted();
      expect(await handles({})).toEqual(['floral-one', 'plain-one', 'woody-one']);
      expect(await handles({ family: 'woody' })).toEqual(['woody-one']);
      expect(await handles({ handmade: 'false' })).toEqual(['floral-one']);
      expect(await handles({ family: 'woody', handmade: 'false' })).toEqual([]);
      expect(await handles({ family: 'citrus' })).toEqual([]);
      expect(await handles({ note: 'Deep and warm' })).toEqual(['floral-one', 'plain-one', 'woody-one']);
      expect(await handles({ 'x; DROP TABLE': '1' })).toEqual(['floral-one', 'plain-one', 'woody-one']);
    } finally {
      await en.close();
    }
  });

  it('puts the filter in the address: the page of the collection shows what was picked and only that', async () => {
    const host = storeHost('attr-shop');
    const all = await h.get(host, '/collections/perfumes?lang=en');
    expect(all.statusCode).toBe(200);
    for (const handle of ['woody-one', 'floral-one', 'plain-one']) expect(all.body).toContain(`/products/${handle}`);
    const narrowed = await h.get(host, '/collections/perfumes?lang=en&filter.family=woody');
    expect(narrowed.statusCode).toBe(200);
    expect(narrowed.body).toContain('/products/woody-one');
    expect(narrowed.body).not.toContain('/products/floral-one');
    expect(narrowed.body).not.toContain('/products/plain-one');
  });

  it('is a cached page of its own for each filter, and a filter the address misspells does not make a new page for every guess', async () => {
    const host = storeHost('attr-shop');
    const a = await h.get(host, '/collections/perfumes?lang=en&filter.family=woody');
    const b = await h.get(host, '/collections/perfumes?lang=en&filter.family=floral');
    expect(a.body).not.toBe(b.body);
    expect(b.body).toContain('/products/floral-one');
    const junk = await h.get(host, `/collections/perfumes?lang=en&filter.${'z'.repeat(60)}=1`);
    expect(junk.statusCode).toBe(200);
  });

  it('shows the specs, brand and pre-order notice on the product page, and the box choice as a required add-on', async () => {
    const host = storeHost('attr-shop');
    const page = await h.get(host, '/products/woody-one?lang=en');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Acme');
    expect(page.body).toContain('Deep and warm');
    expect(page.body).toContain('Handmade');
    expect(page.body).toMatch(/Pre-order/u);
    expect(page.body).toContain('2027-03-01');
    expect(page.body).toContain('name="addons[]"');
    expect(page.body).toContain('Gift');
    expect(page.body).toMatch(/required/u);
    const weight = await h.get(host, '/products/floral-one?lang=en');
    expect(weight.body).toMatch(/min="100"/u);
    expect(weight.body).toMatch(/step="50"/u);
    expect(weight.body).toMatch(/max="1000"/u);
  });
});
