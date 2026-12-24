// SCL-4 (spec 18.1): one of two instances is stopped in the middle of a purchase, and the other finishes it. The
// shopper has the cart open and the checkout page filled when the instance goes (out of rotation first, as a balancer
// does once /readyz says 503); the order is placed, tracked and confirmed by the merchant on the one that is left, and
// no page shows an error and no request answers 5xx. Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';
import * as step from './purchase-steps.ts';

let arabfy: Arabfy;
let browser: Browser;
let merchant: Page;
let shopper: Page;
let store: step.OpenStore;
let trackingUrl = '';
let orderNumber = '';
let servedAtStop: readonly number[] = [];
const problems: string[] = [];
const serverErrors: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy(undefined, { instances: 2 });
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

describe('SCL-4: an instance stops in the middle of a purchase', () => {
  it('has a store with a product and a shopper at the filled checkout page', async () => {
    await step.signUp(merchant, arabfy, 'instance-kill@example.com');
    store = await step.startStore(merchant, arabfy);
    await step.addDeliveryZone(merchant, arabfy, store.storeId);
    await step.publishProduct(merchant, arabfy, store.storeId);
    await step.addToCart(shopper, store);
    await step.fillCheckout(shopper);
  });

  it('stops the first instance, and the second places the order the first never saw', async () => {
    await arabfy.stopInstance(0);
    servedAtStop = arabfy.served();
    trackingUrl = await step.placeOrder(shopper);
    orderNumber = await step.readTracking(shopper);
    expect(await shopper.locator('body').innerText()).not.toMatch(/خطأ|تعذّر|عذرًا/u);
  });

  it('lets the merchant confirm it, and the shopper see it confirmed, on the instance that is left', async () => {
    await step.openOrder(merchant, arabfy, store.storeId, orderNumber);
    await step.confirmOrder(merchant, arabfy, store.storeId);
    await step.trackingSaysConfirmed(shopper, trackingUrl);
    const [stopped, left] = arabfy.served();
    expect(stopped, 'the stopped instance served nothing after it stopped').toBe(servedAtStop[0]);
    expect(left, 'the other instance served the rest').toBeGreaterThan(servedAtStop[1] ?? 0);
  });

  it('had no script error and no server error anywhere', () => {
    expect(problems).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
