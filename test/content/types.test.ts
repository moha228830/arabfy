// CNT-1: a merchant defines a "branch" type with its fields, the panel gets a form
// to edit it from the type alone, and the entries are read in a theme render.
// Asked over HTTP against the real identity, stores and content modules, and the
// real renderer on the render role.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { openPostgresStorefrontWith } from '../../src/modules/themes/infra/data/postgres-storefront.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';
import { BRANCH_FIELDS, createContentKit, type ContentKit, type MerchantStore } from './kit.ts';

let kit: ContentKit;
let shop: MerchantStore;
let pool: RenderPool;
let previousDatabase: string | undefined;

const Type = z.object({ handle: z.string(), fields: z.array(z.object({ key: z.string(), type: z.string() })) });
const Entry = z.object({ id: z.string(), type: z.string(), status: z.string(), position: z.number(), values: z.record(z.string(), z.unknown()) });
const Bilingual = z.object({ ar: z.string() });
const Page = z.object({ items: z.array(Entry), total: z.number() });
const Form = z.object({
  handle: z.string(),
  name: z.object({ ar: z.string(), en: z.string() }),
  fields: z.array(
    z.object({
      key: z.string(),
      widget: z.string(),
      required: z.boolean(),
      label: z.object({ ar: z.string(), en: z.string() }),
      validation: z.record(z.string(), z.unknown()),
      item: z.object({ widget: z.string() }).optional(),
    }),
  ),
});

const base = (store: MerchantStore): string => `/v1/stores/${store.id}/content`;
const token = (): string => shop.owner.sessionToken;

beforeAll(async () => {
  kit = await createContentKit();
  shop = await kit.newStore();
  // The render workers connect from the environment: point them at this database.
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

describe('CNT-1: a "branch" content type', () => {
  it('is defined by the merchant with typed fields', async () => {
    const r = await kit.call(token(), 'POST', `${base(shop)}/types`, { handle: 'branches', nameAr: 'الفروع', nameEn: 'Branches', fields: BRANCH_FIELDS });
    expect(r.status).toBe(201);
    const type = Type.parse(r.body);
    expect(type.handle).toBe('branches');
    expect(type.fields.map((f) => `${f.key}:${f.type}`)).toEqual([
      'name:text', 'city:text', 'phone:text', 'opened_on:date', 'is_open:boolean', 'seats:number', 'photo:image', 'tags:list', 'featured:product_ref', 'secret:text',
    ]);
    const listed = await kit.call(token(), 'GET', `${base(shop)}/types`);
    expect(z.array(Type).parse(listed.body).map((t) => t.handle)).toEqual(['branches']);
  });

  it('gives the panel a form to draw from the type alone, hidden fields left out', async () => {
    const r = await kit.call(token(), 'GET', `${base(shop)}/types/branches/form`);
    expect(r.status).toBe(200);
    const form = Form.parse(r.body);
    expect(form.name).toEqual({ ar: 'الفروع', en: 'Branches' });
    expect(form.fields.map((f) => f.key)).toEqual(['name', 'city', 'phone', 'opened_on', 'is_open', 'seats', 'photo', 'tags', 'featured']);
    const name = form.fields.find((f) => f.key === 'name');
    expect(name).toMatchObject({ widget: 'text', required: true, label: { ar: 'الاسم', en: 'Name' }, validation: { maxLength: 500, bilingual: true } });
    expect(form.fields.find((f) => f.key === 'is_open')?.widget).toBe('checkbox');
    expect(form.fields.find((f) => f.key === 'opened_on')?.validation).toMatchObject({ pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' });
    expect(form.fields.find((f) => f.key === 'tags')).toMatchObject({ widget: 'list', validation: { maxItems: 50 }, item: { widget: 'text' } });
    expect(form.fields.find((f) => f.key === 'featured')?.widget).toBe('product_picker');
    expect(form.fields.find((f) => f.key === 'photo')?.widget).toBe('image');
  });

  it('keeps entries, each checked against the type, in the order the merchant sets', async () => {
    const make = (body: object) => kit.call(token(), 'POST', `${base(shop)}/types/branches/entries`, body);
    const riyadh = await make({
      status: 'active',
      values: {
        name: { ar: 'فرع الرياض', en: 'Riyadh branch' },
        city: { ar: 'الرياض', en: 'Riyadh' },
        opened_on: '2026-03-01',
        is_open: true,
        seats: 40,
        tags: [{ ar: 'عائلي', en: 'family' }, { en: 'wifi' }],
        photo: { src: 'https://cdn.example.com/riyadh.jpg', altAr: 'الواجهة', width: 800, height: 600 },
      },
    });
    expect(riyadh.status).toBe(201);
    const jeddah = await make({ status: 'active', values: { name: { ar: 'فرع جدة' }, city: { ar: 'جدة' } } });
    expect(jeddah.status).toBe(201);
    await make({ status: 'draft', values: { name: { ar: 'فرع قادم' } } });
    const names = (page: z.infer<typeof Page>): unknown[] => page.items.map((e) => Bilingual.parse(e.values['name']).ar);
    const listed = async (): Promise<z.infer<typeof Page>> => Page.parse((await kit.call(token(), 'GET', `${base(shop)}/types/branches/entries`)).body);

    // New entries take the next free place, in the order they were made.
    const first = await listed();
    expect(first.total).toBe(3);
    expect(first.items.map((e) => e.position)).toEqual([0, 1, 2]);
    expect(names(first)).toEqual(['فرع الرياض', 'فرع جدة', 'فرع قادم']);
    expect(first.items[0]?.values).toMatchObject({ is_open: true, seats: 40, opened_on: '2026-03-01', tags: [{ ar: 'عائلي', en: 'family' }, { ar: '', en: 'wifi' }] });

    // The merchant moves Riyadh to the end; what the panel read is what it sends back.
    const riyadhEntry = first.items[0];
    const moved = await kit.call(token(), 'PUT', `${base(shop)}/types/branches/entries/${riyadhEntry?.id}`, { values: riyadhEntry?.values, status: 'active', position: 3 });
    expect(moved.status).toBe(200);
    expect(names(await listed())).toEqual(['فرع جدة', 'فرع قادم', 'فرع الرياض']);
    const active = Page.parse((await kit.call(token(), 'GET', `${base(shop)}/types/branches/entries?status=active`)).body);
    expect(active.total).toBe(2);
  });

  it('refuses an entry that does not match the type, saying which field and why', async () => {
    const url = `${base(shop)}/types/branches/entries`;
    const refusal = async (values: object): Promise<unknown> => {
      const r = await kit.call(token(), 'POST', url, { values });
      expect(r.status).toBe(400);
      return r.body;
    };
    const err = z.object({ code: z.string(), details: z.record(z.string(), z.unknown()).optional() });
    const parsed = async (values: object) => err.parse(await refusal(values));

    expect(await parsed({ city: { ar: 'x' } })).toMatchObject({ code: 'content.value_invalid', details: { field: 'name', reason: 'required' } });
    expect(await parsed({ name: { ar: '' } })).toMatchObject({ details: { field: 'name', reason: 'required' } });
    expect(await parsed({ name: { ar: 'x' }, opened_on: '2026-02-30' })).toMatchObject({ details: { field: 'opened_on', reason: 'not_a_date' } });
    expect(await parsed({ name: { ar: 'x' }, seats: 'forty' })).toMatchObject({ details: { field: 'seats', reason: 'not_a_number' } });
    expect(await parsed({ name: { ar: 'x' }, photo: { src: 'javascript:alert(1)', width: 1, height: 1 } })).toMatchObject({ details: { field: 'photo', reason: 'not_a_url' } });
    expect(await parsed({ name: { ar: 'x' }, photo: { src: '//evil.example/x.png', width: 1, height: 1 } })).toMatchObject({ details: { field: 'photo', reason: 'not_a_url' } });
    expect(await parsed({ name: { ar: 'x' }, featured: 'not-an-id' })).toMatchObject({ details: { field: 'featured', reason: 'not_an_id' } });
    expect(await parsed({ name: { ar: 'x' }, city: { ar: 'م'.repeat(501) } })).toMatchObject({ details: { field: 'city', reason: 'text_too_long' } });
    expect(await parsed({ name: { ar: 'x' }, tags: Array.from({ length: 51 }, () => ({ en: 't' })) })).toMatchObject({ details: { field: 'tags', reason: 'bad_list' } });
    expect(await parsed({ name: { ar: 'x' }, nope: 1 })).toMatchObject({ code: 'content.field_unknown', details: { field: 'nope' } });
    expect(Page.parse((await kit.call(token(), 'GET', url)).body).total).toBe(3);
  });

  it('is read in a theme render: published entries only, in the order and language asked', async () => {
    const files = themeWithSection(
      '{% paginate content.branches by 10 %}{% for b in content.branches %}<li>{{ b.name }}|{{ b.city }}|{{ b.seats }}|{{ b.opened_on }}|{{ b.photo.src }}|{% for t in b.tags %}#{{ t }}{% endfor %}</li>{% endfor %}{% endpaginate %}',
    );
    const result = await pool.render(renderRequest(files, { locale: 'ar', data: { kind: 'store', storeId: shop.id } }));
    if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
    const items = [...result.html.matchAll(/<li>(.*?)<\/li>/gu)].map((m) => m[1]);
    expect(items).toEqual(['فرع جدة|جدة||||', 'فرع الرياض|الرياض|40|2026-03-01|https://cdn.example.com/riyadh.jpg|#عائلي#wifi']);
  });

  it('is read by the storefront data adapter the way the theme sees it', async () => {
    const opened = await openPostgresStorefrontWith({ database: kit.h.td.name }, shop.id, 'en');
    try {
      const page = await opened.data.contentEntries('branches', { page: 1, pageSize: 48 });
      expect(page.items.map((e) => e.fields['name'])).toEqual(['فرع جدة', 'Riyadh branch']);
      expect(page.items[1]?.fields).toMatchObject({ seats: 40, is_open: true, tags: ['family', 'wifi'] });
    } finally {
      await opened.close();
    }
  });

  it('refuses a stranger, a staff member without the scope, and an unknown type', async () => {
    const other = await kit.newStore();
    expect((await kit.call(other.owner.sessionToken, 'GET', `${base(shop)}/types`)).status).toBe(404);
    expect((await kit.call(undefined, 'GET', `${base(shop)}/types`)).status).toBe(401);
    const reader = { ...shop.actor, kind: 'staff' as const, scopes: new Set(['read_content' as const]) };
    await expect(kit.content.listTypes(reader)).resolves.toHaveLength(1);
    await expect(kit.content.createEntry(reader, 'branches', { values: { name: { ar: 'x' } } })).rejects.toMatchObject({ kind: 'forbidden', code: 'actor.scope_missing' });
    expect((await kit.call(token(), 'GET', `${base(shop)}/types/nope/form`)).status).toBe(404);
  });
});

const create = (body: object) => kit.call(token(), 'POST', `${base(shop)}/types`, body);
const field = { key: 'title', type: 'text', labelAr: 'العنوان', labelEn: 'Title' };
const fieldsOf = (n: number) => Array.from({ length: n }, (_, i) => ({ key: `f${i}`, type: 'text', labelEn: `F${i}` }));

describe('content type definitions', () => {
  it('refuse a bad handle, a duplicate type, duplicate keys and a nested list', async () => {
    expect((await create({ handle: 'Bad Handle', nameEn: 'x', fields: [] })).status).toBe(400);
    expect((await create({ handle: 'branches', nameEn: 'again', fields: [] })).status).toBe(409);
    expect((await create({ handle: 'dup', nameEn: 'x', fields: [field, field] })).status).toBe(400);
    expect((await create({ handle: 'nest', nameEn: 'x', fields: [{ ...field, key: 'l', type: 'list', itemType: 'list' }] })).status).toBe(400);
    expect((await create({ handle: 'noitem', nameEn: 'x', fields: [{ ...field, key: 'l', type: 'list' }] })).status).toBe(400);
    expect((await create({ handle: 'wrong', nameEn: 'x', fields: [{ ...field, type: 'blob' }] })).status).toBe(400);
    expect((await create({ handle: 'noname', fields: [] })).status).toBe(400);
  });

  it('take 40 fields and no more', async () => {
    expect((await create({ handle: 'forty', nameEn: 'x', fields: fieldsOf(40) })).status).toBe(201);
    expect((await create({ handle: 'forty_one', nameEn: 'x', fields: fieldsOf(41) })).status).toBe(400);
  });

  it('take 50 types per store and no more', async () => {
    const small = await kit.newStore();
    for (let i = 0; i < 50; i += 1) {
      const r = await kit.call(small.owner.sessionToken, 'POST', `${base(small)}/types`, { handle: `t${i}`, nameEn: `T${i}`, fields: [] });
      expect(r.status).toBe(201);
    }
    const over = await kit.call(small.owner.sessionToken, 'POST', `${base(small)}/types`, { handle: 'one_more', nameEn: 'x', fields: [] });
    expect(over.status).toBe(429);
    expect(over.body).toMatchObject({ code: 'content.type_limit' });
  });

  it('are the database\'s own rule too: a malformed schema cannot be stored by any path', async () => {
    const rejected = kit.h.td.admin.query(
      `INSERT INTO content_types (store_id, id, handle, field_defs) VALUES ($1, gen_random_uuid(), 'raw', '[{"key":"x","type":"blob"}]')`,
      [shop.id],
    );
    await expect(rejected).rejects.toMatchObject({ code: '23514' });
  });
});
