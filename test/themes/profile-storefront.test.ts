// Audit item 1 (critical): the store's name and logo are saved in the profile (panel: general settings), and a store built
// from a ready theme must SHOW them. One source of truth: the profile; a theme setting is only an explicit override.
// The test saves a new name and logo through the stores service and reads the rendered page of each ready theme.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settingsFor } from '../../src/modules/themes/domain/starter-choices.ts';
import type { StarterChoices } from '../../src/modules/themes/domain/starters.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { createRig, makeActiveStore, ownerActor, type Rig } from '../stores/kit.ts';
import { createMediaRow } from '../stores/settings-kit.ts';
import { currentSettings } from './starters-kit.ts';
import { seedVersion } from './db-seed.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const CHOICES: StarterChoices = {
  storeName: { ar: 'اسم البداية', en: 'Start Name' },
  palette: { primary: '#1f6f4a', secondary: '#c2410c' },
  fonts: { ar: 'Cairo', en: 'Montserrat' },
  defaultLanguage: 'ar',
};

let rig: Rig;
let harness: Harness;
const catalog = createFolderCatalog({ dir: THEMES_DIR });

beforeAll(async () => {
  rig = await createRig();
  harness = await startHarness({ database: rig.td, pageCacheBytes: 5_000_000 });
});
afterAll(async () => {
  await harness.close();
  await rig.td.drop();
});

/** The files a store gets from "start from a theme": the shipped files with the choices written into the settings data. */
async function starterFiles(id: string, settings: Readonly<Record<string, string>>): Promise<Record<string, string>> {
  const theme = await catalog.load(id);
  if (theme === undefined) throw new Error(`no theme ${id}`);
  const files: Record<string, string> = { ...theme.files };
  files['config/settings_data.json'] = JSON.stringify({ current: { ...currentSettings(files), ...settings } });
  return files;
}

describe.each(IDS)('the %s theme shows what the profile says', (id) => {
  it('shows the saved names in the header and the footer, and the saved logo in the header, with the page cache on', async () => {
    const { owner, store } = await makeActiveStore(rig, undefined, { name: 'اسم أول' });
    const sub = (await rig.td.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [store.id])).rows[0]?.subdomain ?? '';
    await seedVersion(rig.td, store.id, { final: 'published', files: await starterFiles(id, settingsFor(CHOICES)) });
    const actor = ownerActor(owner, store.id);

    const media = await createMediaRow(rig.td, store.id, 'image/png');
    await rig.service.saveProfile(actor, { nameAr: 'ورد الشام', nameEn: 'Sham Roses', descriptionAr: '', descriptionEn: '', locales: ['ar', 'en'], primaryLocale: 'ar', logoMediaId: media });

    const page = await harness.get(storeHost(sub), '/');
    expect(page.statusCode).toBe(200);
    const header = /<header[\s\S]*?<\/header>/u.exec(page.body)?.[0] ?? '';
    const footer = /<footer[\s\S]*?<\/footer>/u.exec(page.body)?.[0] ?? '';
    expect(page.body).toContain('ورد الشام');
    expect(page.body).not.toContain('اسم البداية');
    expect(footer).toContain('ورد الشام');
    // The logo is the header's picture, on the media host the store's policy allows.
    expect(header).toMatch(new RegExp(`<img[^>]+src="http://media\\.stores\\.localhost/${store.id}/${media}\\.png`, 'u'));

    // A later change shows at once (the revision moved with the profile), and the other language reads its own name.
    await rig.service.saveProfile(actor, { nameAr: 'ورد جديد', nameEn: 'New Roses', descriptionAr: '', descriptionEn: '', locales: ['ar', 'en'], primaryLocale: 'ar', logoMediaId: null });
    const after = await harness.get(storeHost(sub), '/');
    expect(after.body).toContain('ورد جديد');
    expect(after.body).not.toContain('ورد الشام');
    expect(/<header[\s\S]*?<\/header>/u.exec(after.body)?.[0] ?? '').not.toContain('<img');
  });

  it('lets an explicit name in the theme settings win over the profile', async () => {
    const { owner, store } = await makeActiveStore(rig, undefined, { name: 'اسم ثان' });
    const sub = (await rig.td.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [store.id])).rows[0]?.subdomain ?? '';
    await seedVersion(rig.td, store.id, { final: 'published', files: await starterFiles(id, { brand_name_ar: 'علامة المتجر' }) });
    await rig.service.saveProfile(ownerActor(owner, store.id), { nameAr: 'ورد الشام', nameEn: '', descriptionAr: '', descriptionEn: '', locales: ['ar', 'en'], primaryLocale: 'ar', logoMediaId: null });
    const page = await harness.get(storeHost(sub), '/');
    expect(/<header[\s\S]*?<\/header>/u.exec(page.body)?.[0] ?? '').toContain('علامة المتجر');
  });
});
