// The store lends the checkout host's pages one accent colour and one font from its PUBLISHED theme's settings
// (spec 11.6): read as data, validated against a whitelist, and served as the host's own per-store stylesheet,
// so the page's policy stays `style-src 'self'`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedVersion } from '../themes/db-seed.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;

beforeAll(async () => {
  kit = await startPages();
});
afterAll(async () => {
  await kit.close();
});

async function publish(shop: Shop, current: Record<string, unknown>, status: 'published' | 'draft' = 'published'): Promise<void> {
  const files = { 'layout/theme.liquid': '{{ content_for_layout }}', 'config/settings_data.json': JSON.stringify({ current }) };
  await seedVersion(kit.rig.catalog.stores.td, shop.storeId, { final: status, files });
}

const css = (sub: string): ReturnType<Pages['get']> => kit.get(CHECKOUT_HOST, `/checkout.css?s=${sub}`);

describe('/checkout.css?s=<store>', () => {
  it('carries the published theme\'s accent colour and font as custom properties, and a readable text colour on it', async () => {
    const shop = await kit.shop();
    await publish(shop, { color_primary: '#112233', font_body: 'serif' });
    const reply = await css(shop.subdomain);
    expect(reply.statusCode).toBe(200);
    expect(reply.headers['content-type']).toContain('text/css');
    expect(reply.body).toContain('--accent:#112233');
    expect(reply.body).toContain('--on-accent:#ffffff');
    expect(reply.body).toMatch(/--font:Georgia/u);
  });

  it('chooses dark text on a light accent', async () => {
    const shop = await kit.shop();
    await publish(shop, { color_primary: '#f5e050' });
    expect((await css(shop.subdomain)).body).toContain('--on-accent:#1b1b1b');
  });

  it('ignores anything that is not a #rrggbb colour or a listed font, so no CSS can be injected', async () => {
    const shop = await kit.shop();
    await publish(shop, { color_primary: 'red;}body{display:none', font_body: 'x;}a{b:c' });
    const reply = await css(shop.subdomain);
    expect(reply.body).not.toContain('display:none');
    expect(reply.body).not.toContain('--accent:red');
    expect(reply.body).not.toContain('x;}');
  });

  it('reads only the published version, only this store\'s, and falls back to the engine\'s own colours', async () => {
    const draft = await kit.shop();
    await publish(draft, { color_primary: '#abcdef' }, 'draft');
    const other = await kit.shop();
    await publish(other, { color_primary: '#fedcba' });
    for (const sub of [draft.subdomain, 'no-such-shop', 'x', '']) {
      const body = (await css(sub)).body;
      expect(body, sub).not.toContain('#abcdef');
      expect(body, sub).not.toContain('#fedcba');
      expect(body, sub).toContain('background:var(--accent');
    }
    expect((await kit.get(CHECKOUT_HOST, '/checkout.css')).statusCode).toBe(200);
  });

  it('is linked from the pages of that store, whose policy still allows no inline style', async () => {
    const shop = await kit.shop();
    await publish(shop, { color_primary: '#112233' });
    const path = await kit.checkout(shop, await kit.cart(shop));
    const page = await kit.get(CHECKOUT_HOST, path);
    expect(page.body).toContain(`href="/checkout.css?s=${shop.subdomain}"`);
    expect(String(page.headers['content-security-policy'])).not.toContain('unsafe-inline');
    const placed = await kit.post(CHECKOUT_HOST, path, formFor(shop, keyOf(page.body)));
    const tracking = await kit.get(CHECKOUT_HOST, String(placed.headers['location']));
    expect(tracking.body).toContain(`href="/checkout.css?s=${shop.subdomain}"`);
  });
});
