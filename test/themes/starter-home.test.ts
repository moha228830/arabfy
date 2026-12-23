// A merchant who starts from a ready theme gets a store that looks finished, not
// broken (spec 12.1): the home page of a brand-new store has no section that
// points at a collection the store does not have, no heading over nothing, and
// says plainly that there are no products yet; with products, it shows them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settingsFor } from '../../src/modules/themes/domain/starter-choices.ts';
import type { StarterChoices } from '../../src/modules/themes/domain/starters.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';
import { FRESH_TITLES } from '../support/fresh-storefront.ts';
import { currentSettings } from './starters-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const FRESH = new URL('../support/fresh-storefront.ts', import.meta.url);
const catalog = createFolderCatalog({ dir: THEMES_DIR });
const CHOICES: StarterChoices = {
  storeName: { ar: 'متجر الورد', en: 'Rose Shop' },
  palette: { primary: '#1f6f4a', secondary: '#c2410c' },
  fonts: { ar: 'Cairo', en: 'Montserrat' },
  defaultLanguage: 'ar',
  whatsapp: '+97450001234',
  hours: { ar: 'يوميًا ٩ ص - ١٠ م', en: 'Daily 9am - 10pm' },
};
const NO_PRODUCTS = { ar: 'لا توجد منتجات بعد', en: 'No products yet' } as const;

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FRESH });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

/** The theme as a new store has it: the shipped files with the merchant's choices in the settings. */
async function started(id: string): Promise<ThemeSource> {
  const shipped = (await catalog.load(id))?.files ?? {};
  const data = JSON.stringify({ current: { ...currentSettings(shipped), ...settingsFor(CHOICES) } });
  return { ...shipped, 'config/settings_data.json': data };
}

async function home(id: string, locale: 'ar' | 'en', storeId: string): Promise<string> {
  const result = await pool.render(renderRequest(await started(id), { template: 'index', locale, data: { kind: 'store', storeId } }));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

/** Every section of the page that has a heading, with what is left once the heading is taken out. */
function bodiesOfHeadedSections(html: string): string[] {
  const sections = html.match(/<section\b[\s\S]*?<\/section>/gu) ?? [];
  return sections
    .filter((s) => /<h2\b/u.test(s))
    .map((s) => s.replace(/<h2\b[\s\S]*?<\/h2>/gu, '').replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim());
}

describe.each(IDS)('the %s theme on the home page of a new store', (id) => {
  for (const locale of ['ar', 'en'] as const) {
    it(`with no products shows no heading over nothing, and says so, in ${locale}`, async () => {
      const html = await home(id, locale, 'fresh-0');
      expect(bodiesOfHeadedSections(html).filter((body) => body === '')).toEqual([]);
      // The base theme draws nothing at all for a section with nothing to show (design-system.md section 4); the others say so.
      if (id === 'base') expect(html).not.toContain(NO_PRODUCTS[locale]);
      else expect(html).toContain(NO_PRODUCTS[locale]);
      expect(html).not.toContain('class="grid"');
    });

    it(`with three products shows them, in ${locale}`, async () => {
      const html = await home(id, locale, 'fresh-3');
      for (const title of FRESH_TITLES) expect(html).toContain(title);
      expect(html).not.toContain(NO_PRODUCTS[locale]);
      expect(bodiesOfHeadedSections(html).filter((body) => body === '')).toEqual([]);
    });
  }

  it('names no collection that a new store does not have', async () => {
    const files = await started(id);
    expect(files['templates/index.json']).not.toMatch(/bestsellers|perfumes|gifts/u);
  });
});
