// The whole way of «ابدأ مع سنونو» on the real tables (spec 12.1): the real stores
// module, the real ready themes saved and published, the real storefront. After a
// start, the page the shopper opens shows the name and the WhatsApp number, speaks
// the language the merchant chose, and the store is in the country's currency.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../../src/kernel/actor.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { startFromTheme } from '../../src/modules/compat/application/sanono-start.ts';
import type { StartContext } from '../../src/modules/compat/application/start-ports.ts';
import { createWorkingDraft } from '../../src/modules/themes/application/working-draft.ts';
import { createThemeVersions } from '../../src/modules/themes/application/save-version.ts';
import { createStarters } from '../../src/modules/themes/application/starters.ts';
import { createPostgresThemeVersions } from '../../src/modules/themes/infra/data/postgres-theme-versions.ts';
import { createPostgresPublishStore } from '../../src/modules/themes/infra/postgres-publish-store.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { GATE_PASSED } from '../themes/db-seed.ts';
import { startHarness, storeHost, type Harness } from '../themes/storefront-kit.ts';
import { account, confirmEmail, createRig, type Rig } from '../stores/kit.ts';
import { createFakes, NOW, URLS } from './fakes.ts';
import { createStartFakes } from './start-fakes.ts';

let rig: Rig;
let h: Harness;
let ctx: StartContext;

beforeAll(async () => {
  rig = await createRig();
  h = await startHarness({ database: rig.td });
  const versions = createThemeVersions({ store: createPostgresThemeVersions(rig.td.db), gate: () => Promise.resolve(GATE_PASSED) });
  const drafts = createWorkingDraft({ versions, store: createPostgresPublishStore(rig.td.db), recheck: () => Promise.resolve({ passed: true }) });
  const starters = createStarters({ catalog: createFolderCatalog({ dir: THEMES_DIR }), drafts });
  const fakes = createStartFakes({ authenticate: () => Promise.resolve(undefined) });
  ctx = { identity: createFakes().identity, stores: rig.service, clock: createFixedClock(NOW), urls: URLS, ...fakes.deps, starters };
}, 120_000);

afterAll(async () => {
  await h.close();
  await rig.td.drop();
});

let counter = 0;
const body = (extra: Record<string, unknown>): Record<string, unknown> => ({
  operationId: `real-${String((counter += 1))}`,
  storeName: { ar: 'متجر الورد', en: 'Rose Shop' },
  palette: { brand: '#1f1a17', accent: '#f2b84b' },
  fonts: { ar: 'Cairo', en: 'Inter' },
  hours: { ar: 'يوميًا ٩ ص - ١٠ م', en: 'Daily 9am - 10pm' },
  ...extra,
});

async function started(themeId: string, extra: Record<string, unknown>): Promise<{ owner: Principal; storeId: string; subdomain: string }> {
  const owner = account();
  await confirmEmail(rig, owner);
  await startFromTheme(ctx, owner, themeId, body(extra));
  const [store] = await rig.service.listMyStores(owner);
  if (store === undefined) throw new Error('no store was made');
  // Approved: a store waiting for approval is not public (SEC-11).
  await rig.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
  return { owner, storeId: store.id, subdomain: store.subdomain };
}

describe.each(['base', 'restaurant', 'boutique'])('a store started from the %s theme', (theme) => {
  it('opens in English with its names, WhatsApp number and hours, in the Kuwaiti dinar', async () => {
    const { storeId, subdomain } = await started(theme, { defaultLanguage: 'en', country: 'KW', whatsapp: '5012 3456' });
    const page = await h.get(storeHost(subdomain), '/');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<html lang="en"');
    expect(page.body).toContain('Rose Shop');
    expect(page.body).toContain('+96550123456');
    expect(page.body).toContain('Daily 9am - 10pm');
    expect(page.body).not.toContain('class="grid"');
    // The base theme draws nothing for a section with nothing to show; the others say so.
    if (theme === 'base') expect(page.body).not.toContain('No products yet');
    else expect(page.body).toContain('No products yet');
    const profile = await rig.td.admin.query<{ currency: string; primary_locale: string; name_ar: string; name_en: string; whatsapp: string }>(
      'SELECT currency, primary_locale, name_ar, name_en, whatsapp FROM store_profile WHERE store_id = $1',
      [storeId],
    );
    expect(profile.rows[0]).toEqual({ currency: 'KWD', primary_locale: 'en', name_ar: 'متجر الورد', name_en: 'Rose Shop', whatsapp: '+96550123456' });
  });

  it('opens in Arabic with the Arabic name when the merchant chose Arabic, in the Qatari riyal', async () => {
    const { subdomain } = await started(theme, { defaultLanguage: 'ar', country: 'QA', whatsapp: '5000 1234' });
    const page = await h.get(storeHost(subdomain), '/');
    expect(page.body).toContain('<html lang="ar"');
    expect(page.body).toContain('متجر الورد');
    expect(page.body).toContain('+97450001234');
    if (theme === 'base') expect(page.body).not.toContain('لا توجد منتجات بعد');
    else expect(page.body).toContain('لا توجد منتجات بعد');
  });
});
