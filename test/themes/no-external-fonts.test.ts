// Audit item 5: a store's page must not ask another site for a font (its policy is `font-src 'self'` and `style-src 'self'
// 'unsafe-inline'`: Google Fonts is refused, which is a console error and no font). The ready themes use the platform's own
// fonts at /_fonts/ (spec 11.5). Every page of every ready theme, and every stylesheet it links or imports, names no other host.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_FONTS_DIR, createPlatformFonts } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';
import { createFolderCatalog, THEMES_DIR } from '../../src/modules/themes/infra/starters/folder-catalog.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const IDS = ['base', 'restaurant', 'boutique'] as const;
const fonts = createPlatformFonts({ dir: PLATFORM_FONTS_DIR });
const catalog = createFolderCatalog({ dir: THEMES_DIR });
// The pages of a store with nothing in it; the templates differ per theme, a missing one is a 404 page that must be clean as well.
const PATHS = ['/', '/collections', '/collections/all', '/search?q=x', '/cart', '/pages/contact', '/no-such-page'];

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

/** The addresses a page or a stylesheet points at (src, href, url(), @import) that are not on its own site. */
function foreign(text: string): string[] {
  const found = [...text.matchAll(/(?:src|href)\s*=\s*["']?(https?:)?\/\/([^/"'\s>]+)|url\(\s*["']?(https?:)?\/\/([^/"')\s]+)|@import\s+(?:url\(\s*)?["']?(https?:)?\/\/([^/"')\s]+)/giu)];
  return found.map((m) => m[2] ?? m[4] ?? m[5] ?? '').filter((host) => host !== '');
}

describe.each(IDS)('the %s theme', (id) => {
  it('asks no other site for a font or a stylesheet, on any page, and its own font files are the platform\'s', async () => {
    const theme = await catalog.load(id);
    if (theme === undefined) throw new Error(`no theme ${id}`);
    const shop = await h.seedLiveStore(`nofont-${id}`, { files: theme.files });
    const host = storeHost(shop.subdomain);
    const sheets = new Set<string>();
    for (const path of PATHS) {
      const page = await h.get(host, path);
      expect([200, 404], `${id} ${path}`).toContain(page.statusCode);
      // The only outside hosts a page may name are the shopper-facing links the theme prints (a wa.me button), never a font or style host.
      expect(foreign(page.body).filter((x) => x !== host && /font|gstatic|googleapis|typekit|cdn/iu.test(x)), `${id} ${path}`).toEqual([]);
      for (const m of page.body.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/gu)) sheets.add(m[1] ?? '');
    }
    expect(sheets.size).toBeGreaterThan(0);
    for (const href of sheets) {
      expect(href.startsWith('/'), `${id}: ${href}`).toBe(true);
      // The platform's font sheets are read from its own folder (the harness serves no /_fonts/); the theme's own sheet from the store.
      const css = href.startsWith('/_fonts/') ? (await fonts.read(href.slice('/_fonts/'.length)))?.body.toString('utf8') : (await h.get(host, href)).body;
      expect(css, `${id}: ${href}`).toBeDefined();
      expect(foreign(css ?? '').filter((x) => x !== host), `${id}: ${href}`).toEqual([]);
    }
  });
});
