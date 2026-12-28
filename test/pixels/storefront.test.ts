// PXL (spec 18.16): what the pages of a store with pixels carry and what every other store's pages keep, on the real program.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { storefrontCsp } from '../../src/kernel/http/storefront-headers.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { bootPixels, configOf, enablePixel, merchantOf, placeOrder, IDS, TYPED, type Answer, type Program, type Shop } from './program.ts';

let program: Program;
let withPixels: Shop;
let plain: Shop;
let call: Awaited<ReturnType<typeof merchantOf>>;


const get = (shop: Shop, path: string): Promise<Answer> => program.send({ host: shop.host, path });
const onCheckout = (path: string, over: Partial<Parameters<Program['send']>[0]> = {}): Promise<Answer> => program.send({ host: `checkout.${program.domains.stores}`, path, ...over });
const policy = (answer: Answer): string => String(answer.headers['content-security-policy']);
const directive = (answer: Answer, name: string): string => policy(answer).split('; ').find((d) => d.startsWith(`${name} `)) ?? '';

/** The product page path of the shop's product. */
async function productPath(shop: Shop): Promise<string> {
  const r = await program.td.admin.query<{ handle: string }>('SELECT p.handle FROM catalog_products p JOIN catalog_variants v ON v.store_id = p.store_id AND v.product_id = p.id WHERE v.id = $1', [shop.variantId]);
  return `/products/${encodeURIComponent(r.rows[0]?.handle ?? '')}`;
}

const claim = (shop: Shop, token: string, headers: Record<string, string> = {}): Promise<Answer> =>
  onCheckout('/_px/claim', { method: 'POST', body: JSON.stringify({ s: shop.subdomain, t: token }), headers: { 'content-type': 'text/plain;charset=UTF-8', ...headers } });

beforeAll(async () => {
  ({ program } = await bootPixels());
  withPixels = await program.shop();
  plain = await program.shop();
  call = await merchantOf(program, withPixels);
  for (const app of ['meta_pixel', 'tiktok_pixel', 'snap_pixel', 'google_tag'] as const) await enablePixel(call, app);
}, 120_000);
afterAll(async () => {
  await program.stop();
});

describe('PXL: the pixel apps on the store pages', () => {
  it('puts the tag in the head of the enabling store’s pages only', async () => {
    const page = await get(withPixels, '/');
    expect(page.body.indexOf('/_px/p.js')).toBeGreaterThan(-1);
    expect(page.body.indexOf('/_px/p.js')).toBeLessThan(page.body.indexOf('</head>'));
    expect(configOf(page.body)?.['i']).toEqual({
      meta: IDS.meta_pixel.pixel_id,
      tiktok: IDS.tiktok_pixel.pixel_code,
      snap: IDS.snap_pixel.pixel_id,
      google: IDS.google_tag.tag_id,
    });
    expect((await get(plain, '/')).body).not.toContain('/_px/');
    const script = await onCheckout('/_px/p.js');
    expect([script.status, String(script.headers['content-type']).split(';')[0]]).toEqual([200, 'text/javascript']);
  });

  it('opens exactly the providers’ hosts for that store and leaves every other store’s policy as it was', async () => {
    const usual = storefrontCsp({ scheme: 'http', platformDomain: program.domains.platform, storesDomain: program.domains.stores });
    expect(policy(await get(plain, '/'))).toBe(usual);
    const opened = await get(withPixels, '/');
    const added = (name: string): string[] => {
      const before = new Set((usual.split('; ').find((d) => d.startsWith(`${name} `)) ?? '').split(' ').slice(1));
      return directive(opened, name).split(' ').slice(1).filter((s) => !before.has(s) && s !== "'self'").toSorted();
    };
    expect(added('script-src')).toEqual(['https://analytics.tiktok.com', 'https://connect.facebook.net', 'https://sc-static.net', 'https://www.googletagmanager.com']);
    expect(added('connect-src')).toEqual(['https://*.g.doubleclick.net', 'https://*.google-analytics.com', 'https://*.google.com', 'https://analytics.tiktok.com', 'https://connect.facebook.net', 'https://pagead2.googlesyndication.com', 'https://tr.snapchat.com', 'https://www.facebook.com', 'https://www.google.com', 'https://www.google.com.eg', 'https://www.google.com.sa', 'https://www.googletagmanager.com']);
    expect(policy(opened)).not.toContain("script-src 'self' 'unsafe");
    expect(policy(await onCheckout(`/track/${plain.subdomain}`))).not.toContain('facebook');
    expect(policy(await onCheckout(`/track/${withPixels.subdomain}`))).toContain('https://connect.facebook.net');
  });

  it('never loads pixels in a preview', async () => {
    const draft = await seedVersion(program.td, withPixels.storeId, { final: 'passed', files: await baseThemeFiles() });
    const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(program.td.db), clock: systemClock });
    const host = `${(await previews.create({ storeId: withPixels.storeId, versionId: draft })).token}--${withPixels.subdomain}.${program.domains.stores}`;
    const preview = await program.send({ host, path: '/' });
    expect(preview.status).toBe(200);
    expect(preview.body).not.toContain('/_px/');
    expect(policy(preview)).not.toContain('facebook');
  });

  it('tells the script what each page is: page view, product with price, checkout and thank-you, with no personal data', async () => {
    expect(configOf((await get(withPixels, '/')).body)).toMatchObject({ p: 'home', l: 'ar', s: withPixels.subdomain });
    expect(configOf((await get(withPixels, '/products/none')).body)).toMatchObject({ p: expect.any(String) });
    const product = configOf((await get(withPixels, await productPath(withPixels))).body);
    expect(product).toMatchObject({ p: 'product', pr: { value: 45, currency: 'SAR' } });
    expect(z.looseObject({ pr: z.object({ id: z.string() }).loose() }).parse(product).pr.id).toMatch(/^[0-9a-f-]{36}$/u);
    const made = await placeOrder(program, withPixels);
    expect(configOf(made.checkout.body)).toMatchObject({ p: 'checkout', co: { currency: 'SAR' } });
    expect(z.looseObject({ co: z.looseObject({ value: z.number() }) }).parse(configOf(made.checkout.body)).co.value).toBeGreaterThan(0);
    expect(configOf(made.thanks.body)).toMatchObject({ p: 'thanks', o: { store: withPixels.subdomain, token: made.token } });
    for (const page of [made.checkout.body, made.thanks.body]) {
      const config = JSON.stringify(configOf(page));
      for (const value of Object.values(TYPED)) expect(config).not.toContain(value);
    }
  });

  it('gives the browser the Purchase once per order, with the order id as the event id', async () => {
    const made = await placeOrder(program, withPixels);
    const first = await claim(withPixels, made.token);
    expect(first.status).toBe(200);
    const purchase = z.record(z.string(), z.unknown()).parse(JSON.parse(first.body));
    expect(Object.keys(purchase).toSorted()).toEqual(['currency', 'eventId', 'value']);
    const row = await program.td.admin.query<{ id: string; total_minor: string }>('SELECT id, total_minor::text AS total_minor FROM orders WHERE store_id = $1 AND tracking_token = $2', [withPixels.storeId, made.token]);
    expect(purchase).toEqual({ eventId: row.rows[0]?.id, currency: 'SAR', value: Number(row.rows[0]?.total_minor) / 100 });
    // The page reloaded asks again, and is told nothing.
    expect((await claim(withPixels, made.token)).status).toBe(204);
    expect((await claim(plain, made.token)).status).toBe(204);
    expect((await claim(withPixels, 'not-a-token')).status).toBe(204);
    const other = await placeOrder(program, withPixels);
    expect((await claim(withPixels, other.token, { origin: 'http://elsewhere.example' })).status).not.toBe(200);
  });

  it('carries the consent switch to the pages, per store', async () => {
    expect(configOf((await get(withPixels, '/')).body)?.['b']).toBe(false);
    const saved = await call('PUT', '/marketing/pixels', { cookieBanner: true });
    expect(saved.status).toBe(200);
    await expect.poll(async () => configOf((await get(withPixels, '/')).body)?.['b'], { timeout: 15_000 }).toBe(true);
  });

  it('stops at once for a paused app, and the last one gone leaves the store’s policy as every other', async () => {
    for (const app of ['meta_pixel', 'tiktok_pixel', 'snap_pixel', 'google_tag'] as const) expect((await call('POST', `/apps/${app}/pause`)).status).toBe(200);
    await expect.poll(async () => (await get(withPixels, '/')).body.includes('/_px/'), { timeout: 15_000 }).toBe(false);
    expect(policy(await get(withPixels, '/'))).toBe(policy(await get(plain, '/')));
  });
});
