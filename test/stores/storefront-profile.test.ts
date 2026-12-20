// A store made through createStore must be shown by the storefront: the views
// the storefront reads join the store's profile (migration 0003), so the profile
// is made in the same transaction as the store, from what the owner gave, and
// kept in step when the owner renames the store.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedProduct, seedVersion } from '../themes/db-seed.ts';
import { baseThemeFiles, startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';
import { account, adminActor, admin, confirmEmail, createRig, ownerActor, uniqueSubdomain, type Rig } from './kit.ts';

let rig: Rig;
let h: Harness;

beforeAll(async () => {
  rig = await createRig();
  h = await startHarness({ database: rig.td });
});

afterAll(async () => {
  await h.close();
  await rig.td.drop();
});

interface Profile {
  readonly name_ar: string;
  readonly name_en: string;
  readonly currency: string;
  readonly locales: string[];
  readonly primary_locale: string;
  readonly email: string | null;
}

async function profileOf(storeId: string): Promise<Profile | undefined> {
  const r = await rig.td.admin.query<Profile>(
    'SELECT name_ar, name_en, currency, locales, primary_locale, email FROM store_profile WHERE store_id = $1',
    [storeId],
  );
  return r.rows[0];
}

async function ownerEmail(accountId: string): Promise<string> {
  const r = await rig.td.admin.query<{ email: string }>('SELECT email FROM accounts WHERE id = $1', [accountId]);
  return r.rows[0]?.email ?? '';
}

describe('a store made through createStore shows its products', () => {
  it('shows a published product on the storefront of a store made by the real path', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'Sunrise', subdomain: uniqueSubdomain('sun'), currency: 'KWD', locale: 'en' });
    await seedProduct(rig.td, store.id, { handle: 'lamp', titleEn: 'Desk Lamp', titleAr: 'مصباح مكتب' });
    await seedVersion(rig.td, store.id, { final: 'published', files: await baseThemeFiles() });
    // Approved: a store waiting for approval is not public (SEC-11).
    await rig.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);

    const page = await h.get(storeHost(store.subdomain), '/collections/all');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Desk Lamp');
  });

  it('writes the profile with the name, currency, language and e-mail of the owner, in the same transaction', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'Sunrise Coffee', subdomain: uniqueSubdomain('cof'), currency: 'SAR', locale: 'en' });
    expect(await profileOf(store.id)).toEqual({
      name_ar: '',
      name_en: 'Sunrise Coffee',
      currency: 'SAR',
      locales: ['ar', 'en'],
      primary_locale: 'en',
      email: await ownerEmail(owner.id),
    });
  });

  it('puts an Arabic name in the Arabic column and keeps the store language the owner chose', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'قهوة الصباح', subdomain: uniqueSubdomain('qah'), currency: 'KWD' });
    expect(await profileOf(store.id)).toMatchObject({ name_ar: 'قهوة الصباح', name_en: '', currency: 'KWD', primary_locale: 'ar' });
  });

  it('makes no store without its profile: a refused creation leaves neither', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const taken = uniqueSubdomain('dup');
    await rig.service.createStore(owner, { name: 'First', subdomain: taken, currency: 'SAR' });
    const before = await rig.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM store_profile');
    await expect(rig.service.createStore(owner, { name: 'Second', subdomain: taken, currency: 'SAR' })).rejects.toMatchObject({ code: 'store.subdomain_taken' });
    const after = await rig.td.admin.query<{ n: string }>('SELECT count(*) AS n FROM store_profile');
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('follows a rename: the storefront shows the new name, in the column of its script', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'Old Name', subdomain: uniqueSubdomain('ren'), currency: 'SAR' });
    await rig.service.renameStore(ownerActor(owner, store.id), { name: 'New Name' });
    expect(await profileOf(store.id)).toMatchObject({ name_ar: '', name_en: 'New Name' });
    await rig.service.renameStore(ownerActor(owner, store.id), { name: 'اسم جديد' });
    expect(await profileOf(store.id)).toMatchObject({ name_ar: 'اسم جديد', name_en: '' });
  });

  it('does not touch the profile of another store when one is renamed', async () => {
    const a = account();
    const b = account();
    await confirmEmail(rig, a);
    await confirmEmail(rig, b);
    const first = await rig.service.createStore(a, { name: 'Alpha', subdomain: uniqueSubdomain('alp'), currency: 'SAR' });
    const second = await rig.service.createStore(b, { name: 'Beta', subdomain: uniqueSubdomain('bet'), currency: 'SAR' });
    await rig.service.renameStore(ownerActor(a, first.id), { name: 'Alpha Two' });
    expect(await profileOf(second.id)).toMatchObject({ name_en: 'Beta' });
  });

  it('still shows the store after it is approved', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'Approved', subdomain: uniqueSubdomain('app'), currency: 'SAR' });
    await rig.service.approveStore(adminActor(admin(), store.id));
    await seedVersion(rig.td, store.id, { final: 'published', files: await baseThemeFiles() });
    const page = await h.get(storeHost(store.subdomain), '/');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Approved');
  });
});

describe('stores made before the profile was written with them', () => {
  it('get theirs from the migration: the same block, run again over a store without one', async () => {
    const owner = account();
    await confirmEmail(rig, owner);
    const store = await rig.service.createStore(owner, { name: 'Legacy', subdomain: uniqueSubdomain('leg'), currency: 'SAR' });
    await rig.td.admin.query('DELETE FROM store_profile WHERE store_id = $1', [store.id]);
    const text = await readFile(fileURLToPath(new URL('../../db/migrations/0014_storefront.sql', import.meta.url)), 'utf8');
    const block = /^DO \$\$\n[\s\S]*?^\$\$;$/mu.exec(text)?.[0];
    expect(block).toBeDefined();
    await rig.td.asMigrator(block ?? '');
    expect(await profileOf(store.id)).toMatchObject({ name_en: 'Legacy', currency: 'SAR', primary_locale: 'ar', email: await ownerEmail(owner.id) });
  });
});
