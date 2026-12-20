// CNT-2: removing a field, or changing its type, is refused while the published
// theme version or a version a rollback can return to reads it, and the refusal
// names those versions. Hiding the field is always possible; so is removing it
// once no such version reads it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { seedVersion } from '../themes/db-seed.ts';
import { createContentKit, type ContentKit, type MerchantStore } from './kit.ts';

let kit: ContentKit;
let shop: MerchantStore;
let published: string;
let superseded: string;
let draft: string;

const read = (loop: string): string => `{% for branch in content.branches %}${loop}{% endfor %}`;

const Refusal = z.object({
  code: z.string(),
  message: z.string(),
  details: z.object({ fields: z.array(z.object({ key: z.string(), change: z.string(), versions: z.array(z.object({ id: z.string(), status: z.string() })) })) }),
});

const field = (key: string, type = 'text', extra: object = {}) => ({ key, type, labelAr: key, labelEn: key, ...extra });
const BRANCH = [field('name'), field('city'), field('phone'), field('notes'), field('hours')];

const base = (): string => `/v1/stores/${shop.id}/content`;
const token = (): string => shop.owner.sessionToken;
const put = (handle: string, fields: readonly object[]) => kit.call(token(), 'PUT', `${base()}/types/${handle}`, { nameEn: handle, nameAr: handle, fields });

beforeAll(async () => {
  kit = await createContentKit();
  shop = await kit.newStore();
  const made = await kit.call(token(), 'POST', `${base()}/types`, { handle: 'branches', nameEn: 'Branches', nameAr: 'الفروع', fields: BRANCH });
  expect(made.status).toBe(201);
  const td = kit.h.td;
  // A rollback target (read `phone`), then the published version (reads `city`), and a draft that reads `notes` only.
  superseded = await seedVersion(td, shop.id, { final: 'superseded', files: { 'sections/old.liquid': read('{{ branch.phone }}') } });
  published = await seedVersion(td, shop.id, { final: 'published', files: { 'sections/main.liquid': read('<b>{{ branch.city }}</b>') } });
  draft = await seedVersion(td, shop.id, { final: 'draft', files: { 'sections/next.liquid': read('{{ branch.notes }}') } });
  await kit.call(token(), 'POST', `${base()}/types/branches/entries`, {
    status: 'active',
    values: { name: { ar: 'فرع' }, city: { ar: 'مدينة' }, phone: { en: '123' }, notes: { en: 'internal' }, hours: { en: '9-5' } },
  });
});

afterAll(async () => {
  await kit.close();
});

describe('CNT-2: a field a theme version reads', () => {
  it('cannot be removed while the published version reads it, and the refusal names that version', async () => {
    const r = await put('branches', BRANCH.filter((f) => f.key !== 'city'));
    expect(r.status).toBe(409);
    const body = Refusal.parse(r.body);
    expect(body.code).toBe('content.field_in_use');
    expect(body.details.fields).toEqual([{ key: 'city', change: 'removed', versions: [{ id: published, status: 'published' }] }]);
    expect(body.message).toBeTruthy();
  });

  it('cannot be removed while a version a rollback can return to reads it', async () => {
    const r = await put('branches', BRANCH.filter((f) => f.key !== 'phone'));
    expect(r.status).toBe(409);
    expect(Refusal.parse(r.body).details.fields).toEqual([{ key: 'phone', change: 'removed', versions: [{ id: superseded, status: 'superseded' }] }]);
  });

  it('cannot change its type', async () => {
    const r = await put('branches', BRANCH.map((f) => (f.key === 'city' ? field('city', 'number') : f)));
    expect(r.status).toBe(409);
    expect(Refusal.parse(r.body).details.fields).toEqual([{ key: 'city', change: 'type_changed', versions: [{ id: published, status: 'published' }] }]);
  });

  it('is refused whole: nothing of the change is kept, not even the unused field removed beside it', async () => {
    const r = await put('branches', BRANCH.filter((f) => f.key !== 'city' && f.key !== 'hours'));
    expect(r.status).toBe(409);
    const type = z.object({ fields: z.array(z.object({ key: z.string() })) }).parse((await kit.call(token(), 'GET', `${base()}/types/branches`)).body);
    expect(type.fields.map((f) => f.key)).toEqual(['name', 'city', 'phone', 'notes', 'hours']);
    const entries = await kit.call(token(), 'GET', `${base()}/types/branches/entries`);
    expect(JSON.stringify(entries.body)).toContain('9-5');
  });

  it('can be hidden at once: it leaves the form and stays readable', async () => {
    const hidden = BRANCH.map((f) => (f.key === 'city' ? { ...f, hidden: true } : f));
    expect((await put('branches', hidden)).status).toBe(200);
    const form = z.object({ fields: z.array(z.object({ key: z.string() })) }).parse((await kit.call(token(), 'GET', `${base()}/types/branches/form`)).body);
    expect(form.fields.map((f) => f.key)).not.toContain('city');
    const entries = await kit.call(token(), 'GET', `${base()}/types/branches/entries`);
    expect(JSON.stringify(entries.body)).toContain('مدينة');
    // The theme still reads it.
    const opened = await kit.h.td.admin.query("SELECT count(*)::int AS n FROM content_entries WHERE field_values ? 'city'");
    expect(opened.rows[0]).toEqual({ n: 1 });
  });

  it('is not held back by a version that is only a draft: the field goes, and so do its values', async () => {
    const without = BRANCH.filter((f) => f.key !== 'notes').map((f) => (f.key === 'city' ? { ...f, hidden: true } : f));
    expect((await put('branches', without)).status).toBe(200);
    const stored = await kit.h.td.admin.query("SELECT count(*)::int AS n FROM content_entries WHERE field_values ? 'notes'");
    expect(stored.rows[0]).toEqual({ n: 0 });
    expect(draft).toBeTruthy();
  });

  it('can be removed once the version that read it is deleted', async () => {
    const fields = BRANCH.filter((f) => f.key !== 'notes').map((f) => (f.key === 'city' ? { ...f, hidden: true } : f));
    expect((await put('branches', fields.filter((f) => f.key !== 'phone'))).status).toBe(409);
    await kit.h.td.admin.query('DELETE FROM theme_versions WHERE store_id = $1 AND id = $2', [shop.id, superseded]);
    expect((await put('branches', fields.filter((f) => f.key !== 'phone'))).status).toBe(200);
  });

  it('is only counted for the type the theme reads: another type with the same field is free', async () => {
    const events = [field('city'), field('title')];
    expect((await kit.call(token(), 'POST', `${base()}/types`, { handle: 'events', nameEn: 'Events', nameAr: 'فعاليات', fields: events })).status).toBe(201);
    expect((await put('events', [field('title')])).status).toBe(200);
  });
});

describe('CNT-2: a type a theme version reads', () => {
  it('cannot be deleted while a version that can be live reads it, and the refusal names it', async () => {
    const r = await kit.call(token(), 'DELETE', `${base()}/types/branches`);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'content.type_in_use', details: { versions: [{ id: published, status: 'published' }] } });
  });

  it('can be deleted when no such version reads it, with its entries', async () => {
    expect((await kit.call(token(), 'POST', `${base()}/types/events/entries`, { values: { title: { en: 'Launch' } } })).status).toBe(201);
    expect((await kit.call(token(), 'DELETE', `${base()}/types/events`)).status).toBe(204);
    expect((await kit.call(token(), 'GET', `${base()}/types/events`)).status).toBe(404);
    const left = await kit.h.td.admin.query("SELECT count(*)::int AS n FROM content_entries e WHERE NOT EXISTS (SELECT 1 FROM content_types t WHERE t.id = e.type_id)");
    expect(left.rows[0]).toEqual({ n: 0 });
  });

  it('is read by any type when the theme picks the type by name at render time', async () => {
    const other = await kit.newStore();
    const t = other.owner.sessionToken;
    const url = `/v1/stores/${other.id}/content`;
    expect((await kit.call(t, 'POST', `${url}/types`, { handle: 'faq', nameEn: 'FAQ', nameAr: 'أسئلة', fields: [field('question')] })).status).toBe(201);
    await seedVersion(kit.h.td, other.id, { final: 'published', files: { 'sections/faq.liquid': '{% for entry in content[section.settings.content_type] %}{{ entry.question }}{% endfor %}' } });
    const r = await kit.call(t, 'PUT', `${url}/types/faq`, { nameEn: 'FAQ', nameAr: 'أسئلة', fields: [] });
    expect(r.status).toBe(409);
    expect((await kit.call(t, 'DELETE', `${url}/types/faq`)).status).toBe(409);
  });

  it('never looks at another store\'s versions', async () => {
    const lone = await kit.newStore();
    const t = lone.owner.sessionToken;
    const url = `/v1/stores/${lone.id}/content`;
    expect((await kit.call(t, 'POST', `${url}/types`, { handle: 'branches', nameEn: 'B', nameAr: 'ب', fields: [field('city')] })).status).toBe(201);
    // This store has no theme version at all; the first store's published version reads content.branches.city.
    expect((await kit.call(t, 'PUT', `${url}/types/branches`, { nameEn: 'B', nameAr: 'ب', fields: [] })).status).toBe(200);
  });
});
