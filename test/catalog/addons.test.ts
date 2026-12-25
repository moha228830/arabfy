// CAT-13: add-on groups on a product (spec 18.5): minimum and maximum, required, bilingual, a price delta, ids kept
// across an edit, and the merchant's input refused when a group cannot be satisfied.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import type { AddonGroupInput } from '../../src/modules/catalog/domain/addons.ts';
import { actorWith, createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';

let rig: CatalogRig;
let shop: Shop;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});

const group = (over: Partial<AddonGroupInput> = {}): AddonGroupInput => ({
  nameAr: 'الحجم',
  nameEn: 'Size',
  minChoices: 1,
  maxChoices: 1,
  options: [
    { nameAr: 'وسط', nameEn: 'Medium', priceDeltaMinor: '0' },
    { nameAr: 'كبير', nameEn: 'Large', priceDeltaMinor: '500' },
  ],
  ...over,
});

const product = (): Promise<{ id: string }> => rig.catalog.createProduct(shop.owner, { titleEn: 'Burger' });

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof AppError)) throw new Error('expected a refusal');
  return error;
}

describe('CAT-13: add-ons', () => {
  it('keeps groups with both languages, the choice bounds and each option price, and says which are required', async () => {
    const made = await product();
    const saved = await rig.catalog.setAddons(shop.owner, made.id, [group(), group({ nameAr: 'إضافات', nameEn: 'Extras', minChoices: 0, maxChoices: 2 })]);
    expect(saved.map((g) => [g.nameAr, g.nameEn, g.minChoices, g.maxChoices, g.required])).toEqual([
      ['الحجم', 'Size', 1, 1, true],
      ['إضافات', 'Extras', 0, 2, false],
    ]);
    expect(saved[0]?.options.map((o) => [o.nameEn, o.priceDeltaMinor])).toEqual([['Medium', '0'], ['Large', '500']]);
    expect((await rig.catalog.getAddons(shop.owner, made.id)).map((g) => g.id)).toEqual(saved.map((g) => g.id));
  });

  it('keeps the id of a group and an option that is sent back, and gives a new one to the new', async () => {
    const made = await product();
    const first = await rig.catalog.setAddons(shop.owner, made.id, [group()]);
    const sent = first[0]!;
    const second = await rig.catalog.setAddons(shop.owner, made.id, [
      { ...group({ nameEn: 'Portion' }), id: sent.id, options: [{ ...sent.options[0]!, priceDeltaMinor: '50' }, { nameAr: 'عائلي', nameEn: 'Family', priceDeltaMinor: '900' }] },
    ]);
    expect(second[0]?.id).toBe(sent.id);
    expect(second[0]?.options[0]?.id).toBe(sent.options[0]?.id);
    expect(second[0]?.options[1]?.id).not.toBe(sent.options[1]?.id);
    expect(second[0]?.options).toHaveLength(2);
  });

  it('replaces the groups with an empty list, and treats an id from another product as a new one', async () => {
    const a = await product();
    const b = await product();
    const ofA = await rig.catalog.setAddons(shop.owner, a.id, [group()]);
    const ofB = await rig.catalog.setAddons(shop.owner, b.id, [{ ...group(), id: ofA[0]!.id }]);
    expect(ofB[0]?.id).not.toBe(ofA[0]?.id);
    expect(await rig.catalog.setAddons(shop.owner, a.id, [])).toEqual([]);
    expect(await rig.catalog.getAddons(shop.owner, a.id)).toEqual([]);
  });

  it.each([
    ['a minimum above the maximum', group({ minChoices: 2, maxChoices: 1 }), 'catalog.addon_choices_invalid'],
    ['a maximum of zero', group({ minChoices: 0, maxChoices: 0 }), 'catalog.addon_choices_invalid'],
    ['a maximum above the options it offers', group({ maxChoices: 3 }), 'catalog.addon_choices_invalid'],
    ['a negative price', group({ options: [{ nameAr: 'أ', nameEn: 'A', priceDeltaMinor: '-5' }] }), 'catalog.addon_price_invalid'],
    ['a price with a fraction', group({ options: [{ nameAr: 'أ', nameEn: 'A', priceDeltaMinor: '1.5' }] }), 'catalog.addon_price_invalid'],
    ['a group with no name', group({ nameAr: ' ', nameEn: '' }), 'catalog.addon_name_invalid'],
    ['a group with no options', group({ options: [] }), 'catalog.addon_limit'],
  ])('refuses %s', async (_name, input, code) => {
    const made = await product();
    expect(await refusal(rig.catalog.setAddons(shop.owner, made.id, [input]))).toMatchObject({ kind: 'invalid', code });
    expect(await rig.catalog.getAddons(shop.owner, made.id)).toEqual([]);
  });

  it('refuses more than ten groups', async () => {
    const made = await product();
    expect(await refusal(rig.catalog.setAddons(shop.owner, made.id, Array.from({ length: 11 }, () => group())))).toMatchObject({ code: 'catalog.addon_limit' });
  });

  it('is the writer\'s scope: a reader of products cannot set add-ons, and another store cannot see them', async () => {
    const made = await product();
    const reader = actorWith(shop, ['read_products']);
    expect(await refusal(rig.catalog.setAddons(reader, made.id, [group()]))).toMatchObject({ kind: 'forbidden' });
    const other = await makeShop(rig);
    expect(await refusal(rig.catalog.getAddons(other.owner, made.id))).toMatchObject({ kind: 'not_found' });
  });

  it('copies the groups, with new ids, when a product is copied', async () => {
    const made = await product();
    const saved = await rig.catalog.setAddons(shop.owner, made.id, [group()]);
    const copy = await rig.catalog.duplicateProduct(shop.owner, made.id);
    const copied = await rig.catalog.getAddons(shop.owner, copy.id);
    expect(copied.map((g) => g.nameEn)).toEqual(['Size']);
    expect(copied[0]?.id).not.toBe(saved[0]?.id);
    expect(copied[0]?.options.map((o) => o.priceDeltaMinor)).toEqual(['0', '500']);
  });
});
