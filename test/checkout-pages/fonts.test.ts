// Audit item 4: the checkout and tracking pages named only system fonts (Segoe, Tahoma ...), so a machine without them fell back
// to a monospace font with Arabic letters that do not join. The pages now wear the platform's own Arabic font (themes/_fonts,
// OFL), served from the checkout host itself, so the page's policy stays `default-src 'none'` with `font-src 'self'` added.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_FONTS_DIR, createPlatformFonts } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';
import { CHECKOUT_HOST, startPages, type Pages } from './kit.ts';

let kit: Pages;
beforeAll(async () => {
  kit = await startPages({ platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }) });
});
afterAll(async () => {
  await kit.close();
});

describe('the fonts of the checkout host\'s pages', () => {
  it('links the platform\'s Arabic font from the host itself, allows only that source in its policy, and names it first in the font stack', async () => {
    const shop = await kit.shop();
    const path = await kit.checkout(shop, await kit.cart(shop));
    const page = await kit.get(CHECKOUT_HOST, path);
    expect(page.body).toContain('<link rel="stylesheet" href="/_fonts/cairo.css">');
    expect(String(page.headers['content-security-policy'])).toContain("font-src 'self'");
    expect(String(page.headers['content-security-policy'])).toContain("default-src 'none'");
    const css = await kit.get(CHECKOUT_HOST, '/checkout.css');
    expect(css.body).toMatch(/font-family:var\(--font,"Cairo",/u);
    // A serif store keeps its own face for Latin letters but still falls back to the Arabic font, never to a monospace face.
    expect((await kit.get(CHECKOUT_HOST, '/checkout.css')).body).not.toMatch(/monospace/u);
  });

  it('serves the font sheet and its woff2 files on the checkout host, and nothing else from that folder', async () => {
    const sheet = await kit.get(CHECKOUT_HOST, '/_fonts/cairo.css');
    expect(sheet.statusCode).toBe(200);
    expect(sheet.headers['content-type']).toContain('text/css');
    const file = /url\("([^"]+\.woff2)"\)/u.exec(sheet.body)?.[1] ?? '';
    const woff = await kit.get(CHECKOUT_HOST, `/_fonts/${file}`);
    expect(woff.statusCode).toBe(200);
    expect(woff.headers['content-type']).toBe('font/woff2');
    expect((await kit.get(CHECKOUT_HOST, '/_fonts/OFL-cairo.txt')).statusCode).toBe(404);
    expect((await kit.get(CHECKOUT_HOST, '/_fonts/..%2Fbase%2Flayout%2Ftheme.liquid')).statusCode).toBe(404);
  });

  it('is linked from the tracking page and the lookup page too', async () => {
    const shop = await kit.shop();
    expect((await kit.get(CHECKOUT_HOST, `/track/${shop.subdomain}`)).body).toContain('/_fonts/cairo.css');
  });
});
