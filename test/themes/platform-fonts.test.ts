// Platform fonts (spec 11.5, 12.1): every name in STARTER_FONTS is a font the
// platform serves itself, from `themes/_fonts/`, with its licence next to it.
// Nothing here may point at another site.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STARTER_FONTS } from '../../src/modules/themes/domain/starters.ts';
import { PLATFORM_FONTS_DIR, createPlatformFonts, fontSlug } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';

const NAMES = [...new Set([...STARTER_FONTS.ar, ...STARTER_FONTS.en])];
const fonts = createPlatformFonts({ dir: PLATFORM_FONTS_DIR });

describe('platform fonts', () => {
  it('turns a font name into the file name its stylesheet has', () => {
    expect(fontSlug('IBM Plex Sans Arabic')).toBe('ibm-plex-sans-arabic');
    expect(fontSlug('Playfair Display')).toBe('playfair-display');
  });

  it.each(NAMES)('has a stylesheet, woff2 files and a licence for %s', async (name) => {
    const slug = fontSlug(name);
    const css = await fonts.read(`${slug}.css`);
    expect(css?.contentType).toBe('text/css; charset=utf-8');
    const text = css?.body.toString('utf8') ?? '';
    expect(text).toContain(`font-family: "${name}"`);
    const urls = [...text.matchAll(/url\("([^"]+)"\)/gu)].map((m) => m[1] ?? '');
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      expect(url).toMatch(/^[a-z0-9-]+\.woff2$/u); // relative: never another site
      const file = await fonts.read(url);
      expect(file?.contentType).toBe('font/woff2');
      expect(file?.body.subarray(0, 4).toString('latin1')).toBe('wOF2');
    }
    const files = await readdir(PLATFORM_FONTS_DIR);
    expect(files).toContain(`OFL-${slug}.txt`);
  });

  it('serves nothing outside the allow-list: no traversal, no licence text, no unknown file', async () => {
    for (const bad of ['../base/layout/theme.liquid', '..%2Fx.css', 'cairo.css/../x', 'OFL-cairo.txt', 'nope.css', 'cairo-500.woff2', '', 'a/b.css', 'CAIRO.css']) {
      expect(await fonts.read(bad)).toBeUndefined();
    }
  });

  it('has no reference to another site in any stylesheet', async () => {
    for (const file of (await readdir(PLATFORM_FONTS_DIR)).filter((f) => f.endsWith('.css'))) {
      const text = await readFile(join(PLATFORM_FONTS_DIR, file), 'utf8');
      expect(text, file).not.toMatch(/https?:|\/\/|@import/u);
    }
  });
});
