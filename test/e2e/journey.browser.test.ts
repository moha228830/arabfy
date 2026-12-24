// UI-3 (spec 13.6): the whole journey of a merchant and a shopper in real Chromium, over the real program
// (`startApplication`, its listeners, Postgres, the storefront and checkout hosts). Nothing is paid: the studio
// runs on the fake engine and a scripted workshop (boot.ts).
//
//   sign up in the page -> a store from a ready theme -> a delivery zone and a product with stock in the panel
//   -> a shopper (another browser context) adds it to the cart and checks out, cash on delivery
//   -> the merchant sees the order waiting and confirms it in the panel -> the shopper's tracking page says confirmed.
//
// The steps are in purchase-steps.ts, shared with the same journey on two instances. Run in the `browser` service.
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
const problems: string[] = [];
const serverErrors: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy();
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

describe('UI-3: a merchant opens a store and a shopper’s order is confirmed', () => {
  it('signs up in the page and is shown five recovery codes', () => step.signUp(merchant, arabfy, 'journey-merchant@example.com'));

  it('starts a store from a ready theme through the page’s form, and lands in its editor', async () => {
    store = await step.startStore(merchant, arabfy);
  });

  it('shows the new store to a shopper at its own address, with its name', () => step.shopperSeesStore(shopper, store));

  it('adds a delivery zone in the panel’s settings, or no shopper could finish an order', () => step.addDeliveryZone(merchant, arabfy, store.storeId));

  it('makes a product with a price and stock in the panel, and publishes it', () => step.publishProduct(merchant, arabfy, store.storeId));

  it('lets the shopper open the product and put it in the cart', () => step.addToCart(shopper, store));

  it('checks out with cash on delivery on the checkout page, with no script', async () => {
    await step.fillCheckout(shopper);
    trackingUrl = await step.placeOrder(shopper);
  });

  it('shows the shopper the tracking page: thanks, the order number, and waiting for the store', async () => {
    orderNumber = await step.readTracking(shopper);
  });

  it('shows the merchant the order, waiting for confirmation, in the panel', () => step.openOrder(merchant, arabfy, store.storeId, orderNumber));

  it('confirms the order from the panel, and the panel then says confirmed', () => step.confirmOrder(merchant, arabfy, store.storeId));

  it('shows the shopper, on the same tracking page, that the store confirmed the order', () => step.trackingSaysConfirmed(shopper, trackingUrl));

  it('had no script error and no server error anywhere', () => {
    expect(problems).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
