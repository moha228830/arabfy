// PXL (spec 18.16) in real Chromium against the real program: the store's strict policy lets the providers' libraries load,
// the events are queued as each provider documents, consent holds everything back, and nothing personal is sent. The
// providers' hosts are answered here with empty scripts: nothing reaches Meta, TikTok, Snap or Google.
import { chromium, type Browser, type BrowserContext, type Frame, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BROWSER } from '../traffic/kit.ts';
import { bootPixels, enablePixel, merchantOf, placeOrder, IDS, type Program, type Shop } from './program.ts';

let program: Program;
let shop: Shop;
let call: Awaited<ReturnType<typeof merchantOf>>;
let browser: Browser;
let product = '';
const PROVIDERS = /(facebook\.(net|com)|tiktok\.com|sc-static\.net|snapchat\.com|googletagmanager\.com|google-analytics\.com|doubleclick\.net|google\.com)/u;

beforeAll(async () => {
  ({ program } = await bootPixels());
  shop = await program.shop();
  call = await merchantOf(program, shop);
  for (const app of ['meta_pixel', 'tiktok_pixel', 'snap_pixel', 'google_tag'] as const) await enablePixel(call, app);
  const r = await program.td.admin.query<{ handle: string }>('SELECT p.handle FROM catalog_products p JOIN catalog_variants v ON v.store_id = p.store_id AND v.product_id = p.id WHERE v.id = $1', [shop.variantId]);
  product = `/products/${encodeURIComponent(r.rows[0]?.handle ?? '')}`;
  browser = await chromium.launch();
}, 180_000);
afterAll(async () => {
  await browser.close();
  await program.stop();
});

const address = (path: string): string => `http://${shop.host}:${String(program.storefrontPort)}${path}`;

async function visitor(): Promise<{ context: BrowserContext; page: Page; asked: string[]; refused: string[] }> {
  const context = await browser.newContext({ userAgent: BROWSER });
  const asked: string[] = [];
  const refused: string[] = [];
  await context.route((url) => PROVIDERS.test(url.hostname), (route) => {
    asked.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/javascript', body: '' });
  });
  // The platform writes a store's address without the test's port, as it does in production; the browser is sent on to the program.
  await context.route((url) => url.port === '' && url.hostname.endsWith(`.${program.domains.stores}`), async (route) => {
    const to = new URL(route.request().url());
    const host = to.hostname;
    to.hostname = '127.0.0.1';
    to.port = String(program.storefrontPort);
    await route.fulfill({ response: await route.fetch({ url: to.href, headers: { ...route.request().headers(), host } }) });
  });
  context.on('console', (message) => {
    if (/Content Security Policy|Refused to/iu.test(message.text())) refused.push(message.text());
  });
  return { context, page: await context.newPage(), asked, refused };
}

/** What each provider's queue holds, as plain data. Read in the page as text, so the page's globals need no types here. */
const READ = `(() => {
  const plain = (rows) => Array.from(rows || []).map((row) => Array.from(row));
  return JSON.stringify({ meta: plain(window.fbq && window.fbq.queue), tiktok: plain(window.ttq), snap: plain(window.snaptr && window.snaptr.queue), google: plain(window.dataLayer) });
})()`;
const Rows = z.array(z.array(z.unknown()));
const Queues = z.object({ meta: Rows, tiktok: Rows, snap: Rows, google: Rows });
const queues = async (page: Page | Frame): Promise<z.infer<typeof Queues>> => Queues.parse(JSON.parse(z.string().parse(await page.evaluate(READ))));

describe('PXL: the pixel script in a browser', () => {
  it('loads the four libraries asynchronously under the store’s policy and sends PageView and ViewContent', async () => {
    const { context, page, asked, refused } = await visitor();
    await page.goto(address(product), { waitUntil: 'load' });
    await expect.poll(() => new Set(asked.map((u) => new URL(u).hostname))).toEqual(new Set(['connect.facebook.net', 'analytics.tiktok.com', 'sc-static.net', 'www.googletagmanager.com']));
    expect(await page.locator('script[src*="fbevents"], script[src*="analytics.tiktok"], script[src*="scevent"], script[src*="gtag/js"]').evaluateAll((all) => all.every((s) => Reflect.get(s, 'async') === true))).toBe(true);
    const sent = await queues(page);
    expect(sent.meta.map((row) => row.slice(0, 2))).toEqual([['init', IDS.meta_pixel.pixel_id], ['track', 'PageView'], ['track', 'ViewContent']]);
    expect(sent.meta.at(-1)?.[2]).toMatchObject({ value: 45, currency: 'SAR', content_type: 'product' });
    expect(sent.tiktok.map((row) => row[0])).toEqual(['page', 'track']);
    expect(sent.tiktok.at(-1)?.[1]).toBe('ViewContent');
    expect(sent.snap.map((row) => row[1])).toEqual([IDS.snap_pixel.pixel_id, 'PAGE_VIEW', 'VIEW_CONTENT']);
    expect(sent.google.map((row) => row.slice(0, 2))).toContainEqual(['event', 'view_item']);
    expect(refused).toEqual([]);
    await context.close();
  });

  it('sends AddToCart when the shopper adds to the cart', async () => {
    const { context, page } = await visitor();
    await page.goto(address(product), { waitUntil: 'load' });
    await page.locator('form[action="/cart/add"] [type="submit"]').first().click();
    await expect.poll(async () => (await queues(page)).meta.filter((row) => row[1] === 'AddToCart').length).toBe(1);
    expect((await queues(page)).tiktok.map((row) => row[1])).toContain('AddToCart');
    await context.close();
  });

  it('sends Purchase once from the store’s own frame on the thank-you page, never on the checkout host, and not again on reload', async () => {
    const made = await placeOrder(program, shop);
    const { context, page, refused } = await visitor();
    // The checkout host as the platform writes it, without the test's port, so the frame's policy names its parent exactly.
    const thanks = `http://checkout.${program.domains.stores}${made.thanksPath}`;
    const pixelFrame = (): Frame | undefined => page.frames().find((f) => new URL(f.url()).pathname === '/_px/frame');
    const purchases = async (): Promise<unknown[][]> => {
      const found = pixelFrame();
      return found === undefined ? [] : (await queues(found)).meta.filter((row) => row[1] === 'Purchase');
    };
    await page.goto(thanks, { waitUntil: 'load' });
    await expect.poll(async () => (await purchases()).length).toBe(1);
    // The checkout page itself ran no provider, and the frame, on the store's address, cannot read the page's token.
    expect((await queues(page)).meta).toEqual([]);
    expect(new URL(pixelFrame()?.url() ?? 'http://x').origin).toBe(`http://${shop.host}`);
    expect(await pixelFrame()?.evaluate('(() => { try { return String(parent.location.href); } catch (e) { return "blocked"; } })()')).toBe('blocked');
    expect(await pixelFrame()?.evaluate('document.referrer')).toBe('');
    const order = await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE tracking_token = $1', [made.token]);
    expect((await purchases())[0]?.[3]).toEqual({ eventID: order.rows[0]?.id });
    expect((await purchases())[0]?.[2]).toMatchObject({ currency: 'SAR' });
    const claimed = page.waitForResponse((r) => r.url().endsWith('/_px/claim'));
    await page.reload({ waitUntil: 'load' });
    expect((await claimed).status()).toBe(204);
    expect(await purchases()).toEqual([]);
    expect(refused).toEqual([]);
    await context.close();
  });

  it('draws the page and runs its own scripts while a provider never answers', async () => {
    const context = await browser.newContext({ userAgent: BROWSER });
    const hanging: Route[] = [];
    await context.route((url) => PROVIDERS.test(url.hostname), (route) => void hanging.push(route));
    const page = await context.newPage();
    // The document is parsed and the deferred scripts have run without any provider having answered.
    await page.goto(address(product), { waitUntil: 'domcontentloaded', timeout: 10_000 });
    await expect.poll(() => hanging.length).toBeGreaterThanOrEqual(4);
    await page.locator('form[action="/cart/add"] [type="submit"]').first().click();
    await expect.poll(async () => (await queues(page)).meta.filter((row) => row[1] === 'AddToCart').length).toBe(1);
    // Our own script stays small beside the theme's budget (DSN-5).
    const script = await program.send({ host: `checkout.${program.domains.stores}`, path: '/_px/p.js' });
    expect(Buffer.byteLength(script.body)).toBeLessThan(10 * 1024);
    await context.close();
  });

  it('loads nothing until the shopper accepts, and nothing after a refusal', async () => {
    expect((await call('PUT', '/marketing/pixels', { cookieBanner: true })).status).toBe(200);
    const declined = await visitor();
    await expect.poll(async () => {
      await declined.page.goto(address('/'), { waitUntil: 'load' });
      return declined.page.locator('.arabfy-consent').count();
    }, { timeout: 15_000 }).toBe(1);
    expect(declined.asked).toEqual([]);
    expect(await declined.page.locator('.arabfy-consent').getAttribute('dir')).toBe('rtl');
    await declined.page.getByRole('button', { name: 'لا أوافق' }).click();
    await declined.page.goto(address('/cart'), { waitUntil: 'load' });
    expect(await declined.page.locator('.arabfy-consent').count()).toBe(0);
    expect(declined.asked).toEqual([]);
    await declined.context.close();

    const accepted = await visitor();
    await accepted.page.goto(address('/'), { waitUntil: 'load' });
    expect(accepted.asked).toEqual([]);
    await accepted.page.getByRole('button', { name: 'أوافق', exact: true }).click();
    await expect.poll(() => accepted.asked.length).toBeGreaterThanOrEqual(4);
    await accepted.page.goto(address('/cart'), { waitUntil: 'load' });
    expect(await accepted.page.locator('.arabfy-consent').count()).toBe(0);
    await expect.poll(async () => (await queues(accepted.page)).meta.length).toBeGreaterThan(0);
    expect(accepted.refused).toEqual([]);
    await accepted.context.close();
  });
});
