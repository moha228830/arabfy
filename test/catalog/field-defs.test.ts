// CAT-21: custom fields per collection (spec 18.5): five types, values checked against the type, a key a theme reads
// the field by, and a value that is the product's own.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createCatalogRig, makeShop, type CatalogRig, type Shop } from './kit.ts';
import { item } from './m22-kit.ts';

let rig: CatalogRig;
let shop: Shop;
let collectionId: string;

beforeAll(async () => {
  rig = await createCatalogRig();
  shop = await makeShop(rig);
  collectionId = (await rig.catalog.createCollection(shop.owner, { titleEn: 'Perfumes' })).id;
});

afterAll(async () => {
  await rig.stores.td.drop();
});

async function refusal(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  if (!(error instanceof AppError)) throw new Error('expected a refusal');
  return error;
}

const def = (key: string, type: string, extra: Record<string, unknown> = {}) => rig.catalog.createFieldDef(shop.owner, collectionId, { key, nameAr: key, nameEn: key, type, ...extra });

describe('CAT-21: custom fields', () => {
  it('makes a definition of each of the five types, in the order they were made', async () => {
    for (const [key, type] of [['f_text', 'text'], ['f_number', 'number'], ['f_flag', 'boolean'], ['f_date', 'date']] as const) await def(key, type);
    await def('f_family', 'choice', { choices: [{ value: 'woody', ar: 'خشبي', en: 'Woody' }, { value: 'floral', ar: 'زهري', en: 'Floral' }], filterable: true });
    const listed = await rig.catalog.listFieldDefs(shop.owner, collectionId);
    expect(listed.map((d) => [d.key, d.type, d.filterable])).toEqual([
      ['f_text', 'text', false], ['f_number', 'number', false], ['f_flag', 'boolean', false], ['f_date', 'date', false], ['f_family', 'choice', true],
    ]);
    expect(listed.map((d) => d.position)).toEqual([0, 1, 2, 3, 4]);
  });

  it('refuses a bad key, an unknown type, a duplicate key, a choice with no choices and a text with some', async () => {
    expect(await refusal(def('Bad Key', 'text'))).toMatchObject({ code: 'catalog.field_key_invalid' });
    expect(await refusal(def('x_one', 'colour'))).toMatchObject({ code: 'catalog.field_type_invalid' });
    expect(await refusal(def('x_two', 'choice'))).toMatchObject({ code: 'catalog.field_choices_invalid' });
    expect(await refusal(def('x_three', 'text', { choices: [{ value: 'a', ar: 'a', en: 'a' }] }))).toMatchObject({ code: 'catalog.field_choices_invalid' });
    await def('x_dup', 'text');
    expect(await refusal(def('x_dup', 'number'))).toMatchObject({ kind: 'conflict' });
  });

  it('checks a value against the type of its definition, and keeps the one that passes', async () => {
    const made = await item(rig, shop, 1000n);
    const defs = await rig.catalog.listFieldDefs(shop.owner, collectionId);
    const id = (key: string): string => defs.find((d) => d.key === key)?.id ?? '';
    const set = (key: string, value: string | number | boolean | null) => rig.catalog.setFieldValues(shop.owner, made.productId, [{ defId: id(key), value }]);
    expect(await refusal(set('f_number', 'abc'))).toMatchObject({ code: 'catalog.field_value_invalid' });
    expect(await refusal(set('f_flag', 'yes'))).toMatchObject({ code: 'catalog.field_value_invalid' });
    expect(await refusal(set('f_date', '2027-02-30'))).toMatchObject({ code: 'catalog.field_value_invalid' });
    expect(await refusal(set('f_family', 'citrus'))).toMatchObject({ code: 'catalog.field_value_invalid' });
    await set('f_number', 12.5);
    await set('f_flag', true);
    await set('f_date', '2027-03-04');
    await set('f_family', 'woody');
    const values = await rig.catalog.getFieldValues(shop.owner, made.productId);
    expect(Object.fromEntries(values.map((v) => [v.key, v.value]))).toEqual({ f_number: '12.5', f_flag: true, f_date: '2027-03-04', f_family: 'woody' });
    await set('f_number', null);
    expect((await rig.catalog.getFieldValues(shop.owner, made.productId)).map((v) => v.key)).not.toContain('f_number');
  });

  it('renames a definition but keeps its key and type, and deleting it takes its values away', async () => {
    const made = await item(rig, shop, 1000n);
    const d = await def('f_tmp', 'text');
    await rig.catalog.setFieldValues(shop.owner, made.productId, [{ defId: d.id, value: 'hello' }]);
    const renamed = await rig.catalog.updateFieldDef(shop.owner, d.id, { nameEn: 'Temp', filterable: true });
    expect(renamed).toMatchObject({ key: 'f_tmp', type: 'text', nameEn: 'Temp', filterable: true });
    await rig.catalog.deleteFieldDef(shop.owner, d.id);
    expect((await rig.catalog.getFieldValues(shop.owner, made.productId)).map((v) => v.key)).not.toContain('f_tmp');
  });

  it('is the store\'s own: another store cannot read or write a definition', async () => {
    const other = await makeShop(rig);
    const [first] = await rig.catalog.listFieldDefs(shop.owner, collectionId);
    expect(await rig.catalog.listFieldDefs(other.owner, collectionId)).toEqual([]);
    expect(await refusal(rig.catalog.updateFieldDef(other.owner, first?.id ?? '', { nameEn: 'x' }))).toMatchObject({ kind: 'not_found' });
    expect(await refusal(rig.catalog.createFieldDef(other.owner, collectionId, { key: 'zz', nameAr: 'z', nameEn: 'z', type: 'text' }))).toMatchObject({ kind: 'not_found' });
  });
});
