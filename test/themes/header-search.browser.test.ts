// Audit item 6: at 390 px the restaurant theme's search box was too narrow for its own hint («ابحث في المتجر» showed as «ابحث في الد»).
// In a real browser, the hint of every ready theme's header search fits the box, in both languages.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { startHarness, type Harness } from './storefront-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const catalog = createFolderCatalog({ dir: THEMES_DIR });
let h: Harness;
let browser: Browser;
let port = 0;

beforeAll(async () => {
  h = await startHarness();
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = h.app.server.address();
  port = typeof bound === 'object' && bound !== null ? bound.port : 0;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await h?.close();
});

describe.each(IDS)('the %s theme at 390 px', (id) => {
  it.each(['ar', 'en'])('shows the whole hint of the header search box (%s)', async (language) => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    const shop = await h.seedLiveStore(`srch-${id}-${language}`, { files: theme.files });
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: language });
    const page = await context.newPage();
    await page.goto(`http://${shop.subdomain}.stores.localhost:${String(port)}/?lang=${language}`);
    const fit = await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('.header__search input');
      if (input === null) return undefined;
      const style = getComputedStyle(input);
      const probe = document.createElement('span');
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${style.font};letter-spacing:${style.letterSpacing}`;
      probe.textContent = input.placeholder;
      document.body.append(probe);
      const hint = probe.getBoundingClientRect().width;
      probe.remove();
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { hint, room, placeholder: input.placeholder };
    });
    await context.close();
    expect(fit, 'the header has a search box').toBeDefined();
    expect(fit?.room, `${id}/${language}: «${fit?.placeholder ?? ''}» needs ${String(fit?.hint)}px`).toBeGreaterThanOrEqual(fit?.hint ?? 0);
  });
});
