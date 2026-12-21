// The samples of the "start with a ready theme" form are drawn in their own fonts. Those came from Google,
// which the page's policy (font-src 'self') refuses: the request failed with a console error and no sample
// was drawn in its font (audit 23). The page now takes them from the platform's own folder, on its own host.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { merchantPage } from '../../src/modules/compat/http/routes.ts';
import { createPlatformFonts, PLATFORM_FONTS_DIR } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';
import { createFixture } from '../support/http-fixture.ts';

const WEB = fileURLToPath(new URL('../../apps/web/', import.meta.url));

function listed(html: string, name: string): string[] {
  const found = new RegExp(`const ${name} = \\[([^\\]]*)\\]`, 'u').exec(html);
  if (found?.[1] === undefined) throw new Error(`${name} not found in the page`);
  return [...found[1].matchAll(/'([^']+)'/gu)].map((m) => m[1] ?? '');
}

describe('the fonts of the start form', () => {
  it('are named on no other host', async () => {
    const html = await readFile(`${WEB}index.html`, 'utf8');
    expect(html).not.toMatch(/fonts\.googleapis\.com|fonts\.gstatic\.com/u);
  });

  it('are each served by the page’s own host, with a sheet and the files it names', async () => {
    const html = await readFile(`${WEB}index.html`, 'utf8');
    const families = [...new Set([...listed(html, 'SANONO_FONTS_AR'), ...listed(html, 'SANONO_FONTS_EN')])];
    const fx = await createFixture({ bare: true, extra: [merchantPage({ webRoot: WEB, platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }) })] });
    try {
      for (const family of families) {
        const slug = family.toLowerCase().replace(/ /gu, '-');
        const sheet = await fx.server.app.inject({ method: 'GET', url: `/_fonts/${slug}.css` });
        expect(sheet.statusCode, family).toBe(200);
        expect(sheet.headers['content-type'], family).toMatch(/^text\/css/u);
        for (const file of [...sheet.body.matchAll(/url\("([^"]+)"\)/gu)].map((m) => m[1] ?? '')) {
          const font = await fx.server.app.inject({ method: 'GET', url: `/_fonts/${file}` });
          expect([family, font.statusCode, font.headers['content-type']]).toEqual([family, 200, 'font/woff2']);
        }
      }
      // Only a file of the font folder: an escaped way out of it, and a name it does not hold, are not found.
      for (const url of ['/_fonts/..%2Findex.html', '/_fonts/..%2F..%2Fpackage.json', '/_fonts/missing.css']) {
        expect([url, (await fx.server.app.inject({ method: 'GET', url })).statusCode]).toEqual([url, 404]);
      }
    } finally {
      await fx.server.close();
    }
  });
});
