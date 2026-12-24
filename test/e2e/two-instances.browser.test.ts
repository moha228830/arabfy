// SCL-3 (spec 18.1): two copies of the program on one database, every request going to the other copy than the last
// one (boot.ts, `instances: 2`). Signing up, opening a store, a picture uploaded on one copy and shown by the other,
// the live preview of a build, and the purchase from the cart to the merchant's confirmation all succeed, and no
// request is answered with an error: nothing a request needs lives in one process. Run in the `browser` service.
import { chromium, type Browser, type FrameLocator, type Page } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { png } from '../media/images.ts';
import { bootArabfy, type Arabfy } from './boot.ts';
import * as step from './purchase-steps.ts';

const css = (color: string): string => `body { background-color: ${color} !important; }\n`;

let arabfy: Arabfy;
let browser: Browser;
let merchant: Page;
let shopper: Page;
let store: step.OpenStore;
let trackingUrl = '';
let orderNumber = '';
const problems: string[] = [];
const serverErrors: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy(
    (_input, run) =>
      run > 1
        ? [{ do: 'finish', summary: 'ok' }]
        : [
            { do: 'write', path: 'assets/theme.css', content: css('rgb(1, 2, 3)') },
            { do: 'wait', ms: 6000 },
            { do: 'write', path: 'assets/theme.css', content: css('rgb(4, 5, 6)') },
            { do: 'wait', ms: 9000 },
            { do: 'finish', summary: 'ok' },
          ],
    { instances: 2, liveMs: 2500 },
  );
  browser = await chromium.launch();
  merchant = await (await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } })).newPage();
  shopper = await (await browser.newContext({ locale: 'ar', viewport: { width: 390, height: 844 } })).newPage();
  step.watch(merchant, 'merchant', problems, serverErrors);
  step.watch(shopper, 'shopper', problems, serverErrors);
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

const background = (frame: FrameLocator): Promise<string> => frame.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor, undefined, { timeout: 5000 }).catch(() => '');

describe('SCL-3: two instances on one database, requests alternating', () => {
  it('signs a merchant up and opens a store', async () => {
    await step.signUp(merchant, arabfy, 'two-instances@example.com');
    store = await step.startStore(merchant, arabfy);
    await step.shopperSeesStore(shopper, store);
  });

  it('shows a picture uploaded on one instance when the other serves it', async () => {
    const session = await merchant.evaluate(() => localStorage.getItem('nobel.session'));
    const picture = Buffer.from(png(40, 30)).toString('base64');
    const uploaded = await merchant.evaluate(
      async ({ origin, storeId, token, base64 }) => {
        const body = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const answer = await fetch(`${origin}/v1/stores/${storeId}/media`, { method: 'POST', headers: { authorization: `Bearer ${token ?? ''}`, 'content-type': 'image/png', 'x-filename': 'wick.png' }, body });
        return { status: answer.status, text: await answer.text() };
      },
      { origin: arabfy.origin, storeId: store.storeId, token: session, base64: picture },
    );
    expect(uploaded.status).toBe(201);
    const { url } = z.object({ url: z.string() }).parse(JSON.parse(uploaded.text));
    const [first, second] = arabfy.served();
    for (let read = 0; read < 4; read += 1) {
      const loaded = await shopper.evaluate(async (address) => {
        const image = new Image();
        image.src = `${address}${address.includes('?') ? '&' : '?'}read=${String(Math.random())}`;
        await image.decode();
        return image.naturalWidth;
      }, url);
      expect(loaded).toBe(40);
    }
    const [firstAfter, secondAfter] = arabfy.served();
    expect(firstAfter, 'the first instance served some of the reads').toBeGreaterThan(first ?? 0);
    expect(secondAfter, 'the second instance served some of the reads').toBeGreaterThan(second ?? 0);
  });

  it('shows the live preview of a build that either instance runs', async () => {
    await merchant.goto(`${arabfy.origin}/#/`);
    await merchant.waitForSelector('#view-dashboard:not(.hidden)');
    await merchant.fill('#hero-input', 'متجر لبيع القهوة');
    await merchant.click('#hero-send');
    await merchant.waitForURL(/#\/p\//u);
    const frame = merchant.frameLocator('#preview-frame');
    await expect.poll(() => background(frame), { timeout: 40_000 }).toBe('rgb(1, 2, 3)');
    await expect.poll(() => background(frame), { timeout: 40_000 }).toBe('rgb(4, 5, 6)');
  });

  it('takes a purchase from the cart to the merchant’s confirmation', async () => {
    await step.addDeliveryZone(merchant, arabfy, store.storeId);
    await step.publishProduct(merchant, arabfy, store.storeId);
    await step.addToCart(shopper, store);
    await step.fillCheckout(shopper);
    trackingUrl = await step.placeOrder(shopper);
    orderNumber = await step.readTracking(shopper);
    await step.openOrder(merchant, arabfy, store.storeId, orderNumber);
    await step.confirmOrder(merchant, arabfy, store.storeId);
    await step.trackingSaysConfirmed(shopper, trackingUrl);
  });

  it('had both instances serve requests, and no script error or server error anywhere', () => {
    const [first, second] = arabfy.served();
    expect(first).toBeGreaterThan(50);
    expect(second).toBeGreaterThan(50);
    expect(problems).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
