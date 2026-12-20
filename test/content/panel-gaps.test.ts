// Two things the panel asked of the content module: the list of types says how many entries each holds, and
// a field that points at an entry says which type of entry it points at (in the definition and in the form
// description), so the panel can offer that type's entries instead of a box to paste an id into.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppError } from '../../src/kernel/errors.ts';
import { createContentKit, type ContentKit, type MerchantStore } from './kit.ts';

let kit: ContentKit;
let shop: MerchantStore;

beforeAll(async () => {
  kit = await createContentKit();
  shop = await kit.newStore();
});

afterAll(async () => {
  await kit.close();
});

const field = (key: string, type: string, extra: object = {}) => ({ key, type, labelAr: key, labelEn: key, ...extra });
type Fields = Parameters<typeof kit.content.createType>[1]['fields'];
const base = (store: MerchantStore): string => `/v1/stores/${store.id}/content`;

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof AppError) return error.code;
    throw error;
  }
  return 'no error';
}

describe('the entry count of a type', () => {
  it('the list says how many entries each type holds, drafts and archived included, and a new type holds none', async () => {
    const made = await kit.content.createType(shop.actor, { handle: 'counted', nameAr: 'معدود', nameEn: 'Counted', fields: [field('title', 'text')] });
    expect(made.entryCount).toBe(0);
    await kit.content.createType(shop.actor, { handle: 'empty_one', nameAr: 'فارغ', nameEn: 'Empty', fields: [field('title', 'text')] });
    for (const status of ['active', 'draft', 'archived']) await kit.content.createEntry(shop.actor, 'counted', { status, values: { title: { en: status } } });
    const listed = await kit.content.listTypes(shop.actor);
    expect(Object.fromEntries(listed.map((t) => [t.handle, t.entryCount]))).toMatchObject({ counted: 3, empty_one: 0 });
    expect((await kit.content.getType(shop.actor, 'counted')).entryCount).toBe(3);
  });

  it('goes down with a deleted entry, and is the store\'s own count', async () => {
    const entries = await kit.content.listEntries(shop.actor, 'counted', {});
    await kit.content.deleteEntry(shop.actor, 'counted', entries.items[0]?.id ?? '');
    expect((await kit.content.listTypes(shop.actor)).find((t) => t.handle === 'counted')?.entryCount).toBe(2);
    const other = await kit.newStore();
    await kit.content.createType(other.actor, { handle: 'counted', nameAr: 'آخر', nameEn: 'Other', fields: [field('title', 'text')] });
    expect((await kit.content.listTypes(other.actor)).map((t) => [t.handle, t.entryCount])).toEqual([['counted', 0]]);
  });

  it('comes over HTTP in the list and in the one type', async () => {
    const Listed = z.array(z.object({ handle: z.string(), entryCount: z.number() }));
    const r = await kit.call(shop.owner.sessionToken, 'GET', `${base(shop)}/types`);
    expect(Listed.parse(r.body).find((t) => t.handle === 'counted')?.entryCount).toBe(2);
    const one = await kit.call(shop.owner.sessionToken, 'GET', `${base(shop)}/types/counted`);
    expect(one.body).toMatchObject({ handle: 'counted', entryCount: 2 });
  });

  it('a change of the schema keeps the count', async () => {
    const updated = await kit.content.updateType(shop.actor, 'counted', { nameAr: 'معدود', nameEn: 'Counted', fields: [field('title', 'text'), field('more', 'text')] });
    expect(updated.entryCount).toBe(2);
  });
});

describe('the type an entry reference points at', () => {
  it('is kept in the field definition and told in the form description, for the field and for a list of them', async () => {
    const made = await kit.content.createType(shop.actor, {
      handle: 'links',
      nameAr: 'روابط',
      nameEn: 'Links',
      fields: [
        field('title', 'text'),
        field('partner', 'entry_ref', { refType: 'counted' }),
        field('friends', 'list', { itemType: 'entry_ref', refType: 'counted' }),
        field('product', 'product_ref'),
      ],
    });
    expect(made.fields.map((f) => [f.key, f.refType])).toEqual([['title', undefined], ['partner', 'counted'], ['friends', 'counted'], ['product', undefined]]);
    expect((await kit.content.getType(shop.actor, 'links')).fields.find((f) => f.key === 'partner')?.refType).toBe('counted');
    const form = await kit.content.describeForm(shop.actor, 'links');
    const byKey = Object.fromEntries(form.fields.map((f) => [f.key, f]));
    expect(byKey['partner']?.validation).toMatchObject({ refersTo: 'entry', refType: 'counted' });
    expect(byKey['friends']?.item?.validation).toMatchObject({ refersTo: 'entry', refType: 'counted' });
    expect(byKey['product']?.validation).not.toHaveProperty('refType');
    const over = await kit.call(shop.owner.sessionToken, 'GET', `${base(shop)}/types/links/form`);
    expect(JSON.stringify(over.body)).toContain('"refType":"counted"');
  });

  it('is required on an entry reference, and refused on any other field', async () => {
    const make = (fields: Fields) => kit.content.createType(shop.actor, { handle: 'refused', nameAr: 'م', nameEn: 'R', fields });
    expect(await codeOf(make([field('partner', 'entry_ref')]))).toBe('content.fields_invalid');
    expect(await codeOf(make([field('friends', 'list', { itemType: 'entry_ref' })]))).toBe('content.fields_invalid');
    expect(await codeOf(make([field('partner', 'entry_ref', { refType: 'Not A Handle' })]))).toBe('content.fields_invalid');
    expect(await codeOf(make([field('title', 'text', { refType: 'counted' })]))).toBe('content.fields_invalid');
    expect(await codeOf(make([field('friends', 'list', { itemType: 'text', refType: 'counted' })]))).toBe('content.fields_invalid');
    expect((await kit.content.listTypes(shop.actor)).map((t) => t.handle)).not.toContain('refused');
  });

  it('may name the type it is defined in, or one that does not exist yet', async () => {
    const made = await kit.content.createType(shop.actor, { handle: 'tree', nameAr: 'شجرة', nameEn: 'Tree', fields: [field('parent', 'entry_ref', { refType: 'tree' }), field('later', 'entry_ref', { refType: 'comes_later' })] });
    expect(made.fields.map((f) => f.refType)).toEqual(['tree', 'comes_later']);
  });

  it('over HTTP: sent with the field, stored, and a body with the name misspelled is refused', async () => {
    const created = await kit.call(shop.owner.sessionToken, 'POST', `${base(shop)}/types`, {
      handle: 'http_links',
      nameEn: 'Links',
      fields: [{ key: 'partner', type: 'entry_ref', refType: 'counted', labelEn: 'Partner' }],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ fields: [{ key: 'partner', refType: 'counted' }] });
    const wrong = await kit.call(shop.owner.sessionToken, 'POST', `${base(shop)}/types`, { handle: 'http_wrong', nameEn: 'W', fields: [{ key: 'p', type: 'entry_ref', refTyp: 'counted', labelEn: 'P' }] });
    expect(wrong.status).toBe(400);
  });

  it('changing the type a field points at is a change of what the field is, like a change of its type', async () => {
    await kit.content.createEntry(shop.actor, 'links', { values: { title: { en: 'x' }, partner: '00000000-0000-4000-8000-000000000001' } });
    const retargeted = await kit.content.updateType(shop.actor, 'links', {
      nameAr: 'روابط',
      nameEn: 'Links',
      fields: [field('title', 'text'), field('partner', 'entry_ref', { refType: 'tree' }), field('friends', 'list', { itemType: 'entry_ref', refType: 'counted' }), field('product', 'product_ref')],
    });
    expect(retargeted.fields.find((f) => f.key === 'partner')?.refType).toBe('tree');
    const entries = await kit.content.listEntries(shop.actor, 'links', {});
    // The ids it held were entries of the old type: they go, as with a field whose type changed.
    expect(entries.items[0]?.values).not.toHaveProperty('partner');
  });
});
