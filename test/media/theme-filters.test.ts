// The theme's picture filters with a file of the media host (spec 11.2: image_url
// adds ?width= and ?height= to the address, img_tag writes the tag). The address
// of an uploaded file is an ordinary https address to the filters, so a product
// picture or a theme setting that holds one renders as it does for a sample
// picture; the storefront's own policy already lets the media host's pictures in.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storefrontCsp } from '../../src/modules/themes/application/storefront/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { mediaUrl } from '../../src/modules/media/application/url.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';
import { URLS } from './kit.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
const STORE = '0190a1b2-c3d4-7e5f-8a6b-7c8d9e0f1a2b';
const FILE = mediaUrl(URLS, STORE, { id: '0190a1b2-c3d4-7e5f-8a6b-111111111111', contentType: 'image/webp' });

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 1, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function render(body: string): Promise<string> {
  const result = await pool.render(renderRequest(themeWithSection(body), { template: 'product', handle: 'lamp', data: { kind: 'store', storeId: 'media' } }));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

describe('image_url and img_tag with an uploaded file', () => {
  it('adds the size the theme asked for to the media address', async () => {
    const html = await render(`{{ '${FILE}' | image_url: width: 600 | img_tag: 'a lamp' }}`);
    expect(html).toContain(`src="${FILE}?width=600"`);
    expect(html).toContain('alt="a lamp"');
  });

  it('takes the picture of an object that holds a media address', async () => {
    const html = await render(`{% assign pic = '${FILE}' %}{{ pic | image_url: width: 300, height: 200 }}`);
    expect(html).toContain(`${FILE}?width=300&amp;height=200`);
  });

  it('writes nothing for an address that is not a web address', async () => {
    for (const bad of ['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'file:///etc/passwd', '']) {
      const html = await render(`[{{ '${bad}' | image_url: width: 600 | img_tag: 'x' }}]`);
      expect(html, bad).toContain('[]');
    }
  });

  it('the storefront policy lets pictures in from the media host and from nowhere else', () => {
    const csp = storefrontCsp(URLS);
    expect(csp).toMatch(/img-src 'self' https:\/\/media\.stores\.test(;|$)/u);
  });
});
