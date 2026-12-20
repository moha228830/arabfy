// What the owner (or a start from a ready theme) writes into the store's profile
// beyond its name: the name in each language and the WhatsApp number the
// storefront shows (spec 12.1, 13.2). Owner only; the number is read by the store's own country.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { account, adminActor, admin, confirmEmail, createRig, ownerActor, uniqueSubdomain, type Rig } from './kit.ts';

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.td.drop();
});

interface Row {
  readonly name_ar: string;
  readonly name_en: string;
  readonly whatsapp: string | null;
  readonly primary_locale: string;
}

async function profileOf(storeId: string): Promise<Row | undefined> {
  const r = await rig.td.admin.query<Row>('SELECT name_ar, name_en, whatsapp, primary_locale FROM store_profile WHERE store_id = $1', [storeId]);
  return r.rows[0];
}

async function made(currency = 'QAR', locale = 'ar'): Promise<{ owner: ReturnType<typeof account>; storeId: string }> {
  const owner = account();
  await confirmEmail(rig, owner);
  const store = await rig.service.createStore(owner, { name: 'متجر الورد', subdomain: uniqueSubdomain('pd'), currency, locale });
  return { owner, storeId: store.id };
}

describe('updateProfile', () => {
  it('writes both names and the WhatsApp number in the store’s country form, and keeps the language', async () => {
    const { owner, storeId } = await made('QAR', 'en');
    await rig.service.updateProfile(ownerActor(owner, storeId), { nameAr: 'متجر الورد', nameEn: 'Rose Shop', whatsapp: '5000 1234' });
    expect(await profileOf(storeId)).toEqual({ name_ar: 'متجر الورد', name_en: 'Rose Shop', whatsapp: '+97450001234', primary_locale: 'en' });
  });

  it('changes only what it is given, and clears the English name or the number with an empty text', async () => {
    const { owner, storeId } = await made();
    const actor = ownerActor(owner, storeId);
    await rig.service.updateProfile(actor, { nameEn: 'Rose Shop', whatsapp: '+97450001234' });
    await rig.service.updateProfile(actor, { nameEn: '', whatsapp: '' });
    expect(await profileOf(storeId)).toMatchObject({ name_ar: 'متجر الورد', name_en: '', whatsapp: null });
  });

  it('refuses a number that is not one of the store’s country, a blank Arabic name, and anyone but the owner', async () => {
    const { owner, storeId } = await made();
    await expect(rig.service.updateProfile(ownerActor(owner, storeId), { whatsapp: '123' })).rejects.toMatchObject({ code: 'store.whatsapp_invalid' });
    await expect(rig.service.updateProfile(ownerActor(owner, storeId), { nameAr: '   ' })).rejects.toMatchObject({ code: 'store.name_invalid' });
    await expect(rig.service.updateProfile(adminActor(admin(), storeId), { nameEn: 'X' })).rejects.toMatchObject({ code: 'store.owner_only' });
    expect(await profileOf(storeId)).toMatchObject({ name_en: '', whatsapp: null });
  });

  it('does not touch another store', async () => {
    const a = await made();
    const b = await made();
    await rig.service.updateProfile(ownerActor(a.owner, a.storeId), { nameEn: 'Alpha', whatsapp: '5000 1234' });
    expect(await profileOf(b.storeId)).toMatchObject({ name_en: '', whatsapp: null });
  });
});
