// The general settings of a store (spec 13.4, audit item 2): read what the screen shows, save names, description,
// languages and logo in one step, and see the page revision move so the storefront serves the change at once.
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { actorWith, createMediaRow } from './settings-kit.ts';
import { account, confirmEmail, createRig, ownerActor, uniqueSubdomain, type Rig } from './kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.td.drop();
});

async function made(currency = 'SAR'): Promise<{ owner: ReturnType<typeof account>; storeId: string }> {
  const owner = account();
  await confirmEmail(rig, owner);
  const store = await rig.service.createStore(owner, { name: 'متجر الورد', subdomain: uniqueSubdomain('ss'), currency, locale: 'ar' });
  return { owner, storeId: store.id };
}

async function revisionOf(storeId: string): Promise<number> {
  const r = await rig.td.admin.query<{ revision: string }>('SELECT revision::text FROM store_revision WHERE store_id = $1', [storeId]);
  return Number(r.rows[0]?.revision ?? 0);
}

describe('getProfile', () => {
  it('answers the names, the description, the languages, the currency and the address parts', async () => {
    const { owner, storeId } = await made('SAR');
    const profile = await rig.service.getProfile(ownerActor(owner, storeId));
    expect(profile).toMatchObject({ nameAr: 'متجر الورد', nameEn: '', descriptionAr: '', descriptionEn: '', currency: 'SAR', locales: ['ar', 'en'], primaryLocale: 'ar', logo: null });
    expect(profile.subdomain).toMatch(/^ss/u);
  });

  it('is read by a staff member of the settings group and refused to one without a settings right', async () => {
    const { storeId } = await made();
    const reader = await rig.service.getProfile(actorWith(storeId, ['read_settings']));
    expect(reader.nameAr).toBe('متجر الورد');
    await expect(rig.service.getProfile(actorWith(storeId, ['read_products']))).rejects.toMatchObject({ code: 'actor.scope_missing' });
  });
});

describe('saveProfile', () => {
  it('writes both names, both descriptions, the languages and the logo, renames the store and moves the page revision', async () => {
    const { owner, storeId } = await made();
    const media = await createMediaRow(rig.td, storeId, 'image/png');
    const before = await revisionOf(storeId);
    await rig.service.saveProfile(ownerActor(owner, storeId), {
      nameAr: 'ورد الشام',
      nameEn: 'Sham Roses',
      descriptionAr: 'ورد طبيعي',
      descriptionEn: 'Fresh flowers',
      locales: ['ar', 'en'],
      primaryLocale: 'en',
      logoMediaId: media,
    });
    const profile = await rig.service.getProfile(ownerActor(owner, storeId));
    expect(profile).toMatchObject({ nameAr: 'ورد الشام', nameEn: 'Sham Roses', descriptionAr: 'ورد طبيعي', descriptionEn: 'Fresh flowers', primaryLocale: 'en', logo: { mediaId: media, contentType: 'image/png' } });
    // The list of stores shows the name of the primary language.
    expect((await rig.service.listMyStores(owner))[0]?.name).toBe('Sham Roses');
    expect(await revisionOf(storeId)).toBeGreaterThan(before);
    // The storefront reads it through the public view.
    const seen = await rig.td.db.withStore(storeId, (tx) => sql<{ description_en: string; logo_content_type: string }>`SELECT description_en, logo_content_type FROM pub_stores_profile`.execute(tx));
    expect(seen.rows[0]).toEqual({ description_en: 'Fresh flowers', logo_content_type: 'image/png' });
  });

  it('removes the logo with null, and a deleted picture stops being the logo', async () => {
    const { owner, storeId } = await made();
    const actor = ownerActor(owner, storeId);
    const media = await createMediaRow(rig.td, storeId, 'image/png');
    const base = { nameAr: 'متجر', nameEn: '', descriptionAr: '', descriptionEn: '', locales: ['ar'] as const, primaryLocale: 'ar' as const };
    await rig.service.saveProfile(actor, { ...base, logoMediaId: media });
    await rig.td.admin.query('DELETE FROM media_objects WHERE id = $1', [media]);
    expect((await rig.service.getProfile(actor)).logo).toBeNull();
    const again = await createMediaRow(rig.td, storeId, 'image/webp');
    await rig.service.saveProfile(actor, { ...base, logoMediaId: again });
    await rig.service.saveProfile(actor, { ...base, logoMediaId: null });
    expect((await rig.service.getProfile(actor)).logo).toBeNull();
  });

  it('refuses a logo of another store, a font, a primary language that is not offered, no language, and too long a text', async () => {
    const a = await made();
    const b = await made();
    const actor = ownerActor(a.owner, a.storeId);
    const base = { nameAr: 'متجر', nameEn: '', descriptionAr: '', descriptionEn: '', locales: ['ar', 'en'] as const, primaryLocale: 'ar' as const, logoMediaId: null };
    const theirs = await createMediaRow(rig.td, b.storeId, 'image/png');
    await expect(rig.service.saveProfile(actor, { ...base, logoMediaId: theirs })).rejects.toMatchObject({ code: 'store.logo_invalid' });
    await expect(rig.service.saveProfile(actor, { ...base, logoMediaId: randomUUID() })).rejects.toMatchObject({ code: 'store.logo_invalid' });
    const font = await createMediaRow(rig.td, a.storeId, 'font/woff2');
    await expect(rig.service.saveProfile(actor, { ...base, logoMediaId: font })).rejects.toMatchObject({ code: 'store.logo_invalid' });
    await expect(rig.service.saveProfile(actor, { ...base, locales: ['ar'], primaryLocale: 'en' })).rejects.toMatchObject({ code: 'store.locale_invalid' });
    await expect(rig.service.saveProfile(actor, { ...base, locales: [] })).rejects.toMatchObject({ code: 'store.locale_invalid' });
    await expect(rig.service.saveProfile(actor, { ...base, descriptionAr: 'ش'.repeat(501) })).rejects.toMatchObject({ code: 'store.description_invalid' });
    await expect(rig.service.saveProfile(actor, { ...base, nameAr: '  ', nameEn: '' })).rejects.toMatchObject({ code: 'store.name_invalid' });
    expect((await rig.service.getProfile(actor)).nameAr).toBe('متجر الورد');
  });

  it('is the right of the settings group, not of every staff member, and never of another store', async () => {
    const { storeId } = await made();
    const other = await made();
    const body = { nameAr: 'اسم', nameEn: '', descriptionAr: '', descriptionEn: '', locales: ['ar'] as const, primaryLocale: 'ar' as const, logoMediaId: null };
    await rig.service.saveProfile(actorWith(storeId, ['write_settings']), body);
    await expect(rig.service.saveProfile(actorWith(storeId, ['write_products']), body)).rejects.toMatchObject({ code: 'actor.scope_missing' });
    await expect(rig.service.saveProfile(actorWith(other.storeId, ['write_settings']), { ...body, nameAr: 'غريب' })).resolves.toBeUndefined();
    expect((await rig.service.getProfile(ownerActor(other.owner, other.storeId))).nameAr).toBe('غريب');
    expect((await rig.service.getProfile(actorWith(storeId, ['read_settings']))).nameAr).toBe('اسم');
  });

  it('writes one audit line', async () => {
    const { owner, storeId } = await made();
    await rig.service.saveProfile(ownerActor(owner, storeId), { nameAr: 'اسم', nameEn: '', descriptionAr: '', descriptionEn: '', locales: ['ar'], primaryLocale: 'ar', logoMediaId: null });
    const r = await rig.td.admin.query<{ n: string }>("SELECT count(*)::text AS n FROM audit_log WHERE store_id = $1 AND action = 'store.profile_changed'", [storeId]);
    expect(r.rows[0]?.n).toBe('1');
  });
});
