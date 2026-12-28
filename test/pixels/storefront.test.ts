// PXL (spec 18.16): what the pages of a store with pixels carry and what every other store's pages keep, on the real program.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { storefrontCsp } from '../../src/kernel/http/storefront-headers.ts';
import { purchaseClaim } from '../../src/modules/pixels/index.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { systemClock } from '../../src/kernel/clock.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { bootPixels, configOf, enablePixel, frameOf, merchantOf, placeOrder, IDS, TYPED, type Answer, type Program, type Shop } from './program.ts';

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

const claim = (shop: Shop, value: string, headers: Record<string, string> = {}): Promise<Answer> =>
  program.send({ host: shop.host, path: '/_px/claim', method: 'POST', body: JSON.stringify({ c: value }), headers: { 'content-type': 'text/plain;charset=UTF-8', origin: `http://${shop.host}`, ...headers } });

/** The frame a checkout-host page carries, fetched from the store's own host as the browser would. */
async function frame(page: Answer): Promise<{ address: URL; answer: Answer }> {
  const address = frameOf(page.body);
  if (address === undefined) throw new Error('the page carries no pixel frame');
  return { address, answer: await program.send({ host: address.hostname, path: `${address.pathname}${address.search}` }) };
}
const claimOf = async (page: Answer): Promise<string> => z.object({ o: z.object({ claim: z.string() }) }).parse(configOf((await frame(page)).answer.body)).o.claim;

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
    expect(policy(await onCheckout(`/track/${withPixels.subdomain}`))).not.toContain('facebook');
    expect(policy((await frame(await onCheckout(`/track/${withPixels.subdomain}`))).answer)).toContain('https://connect.facebook.net');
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
    const checkout = configOf((await frame(made.checkout)).answer.body);
    expect(checkout).toMatchObject({ p: 'checkout', f: 1, co: { currency: 'SAR' } });
    expect(z.looseObject({ co: z.looseObject({ value: z.number() }) }).parse(checkout).co.value).toBeGreaterThan(0);
    const thanks = configOf((await frame(made.thanks)).answer.body);
    expect(thanks).toMatchObject({ p: 'thanks', f: 1 });
    const order = await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE tracking_token = $1', [made.token]);
    expect(await claimOf(made.thanks)).toMatch(new RegExp(`^${order.rows[0]?.id ?? 'x'}\\.[0-9a-f]{32}$`, 'u'));
    for (const page of [made.checkout, made.thanks]) {
      const config = JSON.stringify(configOf((await frame(page)).answer.body));
      for (const value of [...Object.values(TYPED), made.token]) expect(config).not.toContain(value);
    }
  });

  it('runs no provider on the checkout host, whose addresses hold the order’s token: a frame of the store’s own address does', async () => {
    const made = await placeOrder(program, withPixels);
    const tracked = await onCheckout(`/track/${withPixels.subdomain}`);
    // The address the platform writes for the store, as every other link to it is written.
    const origin = `http://${withPixels.host}`;
    for (const page of [made.checkout, made.thanks, tracked]) {
      expect(page.body).not.toContain('/_px/p.js');
      expect(directive(page, 'script-src')).toBe('');
      expect(directive(page, 'connect-src')).toBe('');
      expect(directive(page, 'frame-src')).toBe(`frame-src ${origin}`);
      const { address, answer } = await frame(page);
      expect(address.origin).toBe(origin);
      expect(address.href).not.toContain(made.token);
      expect(frameOf(page.body) === undefined ? '' : page.body).toMatch(/<iframe [^>]*referrerpolicy="no-referrer"[^>]*sandbox="allow-scripts allow-same-origin"/u);
      expect(answer.status).toBe(200);
      expect(directive(answer, 'frame-ancestors')).toBe(`frame-ancestors http://checkout.${program.domains.stores}`);
      expect(directive(answer, 'script-src')).toContain('connect.facebook.net');
    }
    // A store without pixels: no frame, and the policy stays the engine's own.
    const other = await placeOrder(program, plain);
    expect(frameOf(other.thanks.body)).toBeUndefined();
    expect(directive(other.thanks, 'frame-src')).toBe('');
  });

  it('gives the browser the Purchase once per order, with the order id as the event id', async () => {
    const made = await placeOrder(program, withPixels);
    const held = await claimOf(made.thanks);
    // The token itself is no claim.
    expect((await claim(withPixels, made.token)).status).toBe(204);
    expect((await claim(withPixels, `${held.split('.')[0] ?? ''}.${'0'.repeat(32)}`)).status).toBe(204);
    const first = await claim(withPixels, held);
    expect(first.status).toBe(200);
    const purchase = z.record(z.string(), z.unknown()).parse(JSON.parse(first.body));
    expect(Object.keys(purchase).toSorted()).toEqual(['currency', 'eventId', 'value']);
    const row = await program.td.admin.query<{ id: string; total_minor: string }>('SELECT id, total_minor::text AS total_minor FROM orders WHERE store_id = $1 AND tracking_token = $2', [withPixels.storeId, made.token]);
    expect(purchase).toEqual({ eventId: row.rows[0]?.id, currency: 'SAR', value: Number(row.rows[0]?.total_minor) / 100 });
    // The page reloaded asks again, and is told nothing.
    expect((await claim(withPixels, held)).status).toBe(204);
    expect((await claim(plain, held)).status).toBe(204);
    expect((await claim(withPixels, 'not-a-claim')).status).toBe(204);
    const other = await placeOrder(program, withPixels);
    const otherId = await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE tracking_token = $1', [other.token]);
    expect((await claim(withPixels, purchaseClaim(otherId.rows[0]?.id ?? '', other.token), { origin: 'http://elsewhere.example' })).status).not.toBe(200);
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
