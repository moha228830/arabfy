// Audit round 4 (item 7): a sold-out product page kept the «quantity» field beside its disabled «sold out» button.
// In every ready theme, when nothing of the product can be bought there is no quantity field to fill in; when
// something can, there is one.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { seedProduct } from './db-seed.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 120_000);
afterAll(async () => {
  await h.close();
});

describe.each(IDS)('the %s theme product page', (id) => {
  it('has no quantity field when every variant is sold out, in both languages', async () => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    const shop = await h.seedLiveStore(`so-${id}`, { files: theme.files });
    await seedProduct(h.td, shop.id, { handle: 'gone', titleEn: 'Gone', titleAr: 'نفد', variants: [{ price: 1000, available: 0 }] });
    await seedProduct(h.td, shop.id, { handle: 'here', titleEn: 'Here', titleAr: 'موجود', variants: [{ price: 1000, available: 5 }] });
    for (const lang of ['ar', 'en']) {
      const gone = await h.get(storeHost(shop.subdomain), `/products/gone?lang=${lang}`);
      expect(gone.statusCode).toBe(200);
      expect(gone.body, `${id}/${lang}: the sold-out notice`).toContain('class="notice"');
      expect(gone.body, `${id}/${lang}: the quantity field of a sold-out product`).not.toContain('name="quantity"');
      expect(gone.body, `${id}/${lang}: the sold-out button is still there, disabled`).toMatch(/<button class="button[^"]*button--block[^"]*" type="submit"[^>]*\bdisabled>/u);
      const here = await h.get(storeHost(shop.subdomain), `/products/here?lang=${lang}`);
      expect(here.body, `${id}/${lang}: the quantity field of a product that can be bought`).toContain('name="quantity"');
    }
  });

  it('has the quantity field while at least one variant can still be bought', async () => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    const shop = await h.seedLiveStore(`so2-${id}`, { files: theme.files });
    await seedProduct(h.td, shop.id, {
      handle: 'mixed',
      titleEn: 'Mixed',
      titleAr: 'مختلط',
      variants: [
        { price: 1000, available: 0 },
        { price: 1200, available: 3 },
      ],
    });
    const mixed = await h.get(storeHost(shop.subdomain), '/products/mixed');
    expect(mixed.body).toContain('name="quantity"');
  });
});
