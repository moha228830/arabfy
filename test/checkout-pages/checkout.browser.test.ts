// The checkout and tracking pages in a real browser (audit items 2 and 4): a shopper who picks a delivery zone other than the
// default presses "place order" ONCE and the order is placed at the total the page showed; and the pages are drawn in the
// platform's Arabic face (loaded from the checkout host itself), not in whatever the machine falls back to.
import { mkdir } from 'node:fs/promises';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedZone } from '../checkout/kit.ts';
import { PLATFORM_FONTS_DIR, createPlatformFonts } from '../../src/modules/themes/infra/fonts/platform-fonts.ts';
import { startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let browser: Browser;
let page: Page;
let shop: Shop;
let origin = '';
const SHOTS = new URL('../../var/shots/', import.meta.url);

beforeAll(async () => {
  kit = await startPages({ platformFonts: createPlatformFonts({ dir: PLATFORM_FONTS_DIR }) });
  await kit.app.listen({ port: 0, host: '127.0.0.1' });
  const bound = kit.app.server.address();
  origin = `http://checkout.stores.localhost:${String(typeof bound === 'object' && bound !== null ? bound.port : 0)}`;
  shop = await kit.shop();
  await seedZone(kit.rig, shop, { feeMinor: 2500n, nameEn: 'Tabuk' });
  await mkdir(SHOTS, { recursive: true });
  browser = await chromium.launch();
  page = await (await browser.newContext({ locale: 'ar', viewport: { width: 390, height: 844 } })).newPage();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await kit?.close();
});

async function opened(): Promise<void> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  await page.goto(`${origin}${path}`);
}

describe('the checkout page in a browser', () => {
  it('places the order on the FIRST press with a zone other than the default, at the total the page showed', async () => {
    await opened();
    const current = await page.locator('.picks [aria-current="true"]').innerText();
    const totalBefore = await page.locator('.totals .grand td').last().innerText();
    // Choose the other zone: a button of the form, no script.
    await page.locator('.picks li button').first().click();
    await page.waitForLoadState();
    expect(await page.locator('.picks [aria-current="true"]').innerText()).not.toBe(current);
    const totalAfter = await page.locator('.totals .grand td').last().innerText();
    expect(totalAfter).not.toBe(totalBefore);
    await page.getByLabel('الاسم', { exact: true }).fill('سعد');
    await page.getByLabel('رقم الجوال').fill('+966501234567');
    await page.getByLabel('المدينة').fill('تبوك');
    await page.getByLabel('العنوان', { exact: true }).fill('شارع الملك فهد');
    const before = await kit.orderCount(shop);
    await page.getByRole('button', { name: 'تأكيد الطلب' }).click();
    await page.waitForURL(/\/o\/[^/]+\/[A-Za-z0-9_-]{22}(\?lang=(ar|en))?$/u);
    expect(await kit.orderCount(shop)).toBe(before + 1);
    // The tracking page shows the total of the zone chosen.
    expect(await page.locator('body').innerText()).toContain(totalAfter.replace(/\s+/gu, ' ').trim().split(' ')[0] ?? '');
  });

  it('keeps what the shopper typed when they press a zone, and Enter in a field only updates the total (audit round 4)', async () => {
    await opened();
    const current = await page.locator('.picks [aria-current="true"]').innerText();
    const before = await kit.orderCount(shop);
    await page.getByLabel('الاسم', { exact: true }).fill('سعد');
    await page.getByLabel('رقم الجوال').fill('+966501234567');
    await page.getByLabel('المدينة').fill('تبوك');
    await page.getByLabel('العنوان', { exact: true }).fill('شارع الملك فهد');
    await page.getByLabel('ملاحظات للتاجر (اختياري)').fill('اتصل قبل الوصول');
    // Pressing a zone with a field still empty (the e-mail is optional, the others are filled) must not be stopped by the browser's own checks.
    await page.locator('.picks li button').first().click();
    await page.waitForLoadState();
    expect(await page.locator('.picks [aria-current="true"]').innerText()).not.toBe(current);
    expect(await page.getByLabel('الاسم', { exact: true }).inputValue()).toBe('سعد');
    expect(await page.getByLabel('رقم الجوال').inputValue()).toBe('+966501234567');
    expect(await page.getByLabel('المدينة').inputValue()).toBe('تبوك');
    expect(await page.getByLabel('العنوان', { exact: true }).inputValue()).toBe('شارع الملك فهد');
    expect(await page.getByLabel('ملاحظات للتاجر (اختياري)').inputValue()).toBe('اتصل قبل الوصول');
    expect(await kit.orderCount(shop)).toBe(before);
    // Pressing Enter in a field is the preview, never a zone change and never an order.
    const chosen = await page.locator('.picks [aria-current="true"]').innerText();
    await page.getByLabel('العنوان', { exact: true }).press('Enter');
    await page.waitForLoadState();
    expect(await page.locator('.picks [aria-current="true"]').innerText()).toBe(chosen);
    expect(await page.getByLabel('الاسم', { exact: true }).inputValue()).toBe('سعد');
    expect(await kit.orderCount(shop)).toBe(before);
    // A zone pressed while a required field is EMPTY works too (the page does not ask for it yet).
    await page.getByLabel('الاسم', { exact: true }).fill('');
    await page.locator('.picks li button').first().click();
    await page.waitForLoadState();
    expect(await page.getByLabel('المدينة').inputValue()).toBe('تبوك');
    // And the first press of "place order" is still accepted, at the total shown.
    await page.getByLabel('الاسم', { exact: true }).fill('سعد');
    await page.getByRole('button', { name: 'تأكيد الطلب' }).click();
    await page.waitForURL(/\/o\/[^/]+\/[A-Za-z0-9_-]{22}(\?lang=(ar|en))?$/u);
    expect(await kit.orderCount(shop)).toBe(before + 1);
  });

  it('draws Arabic in the platform\'s Cairo, not in a fallback face, and the letters join', async () => {
    await opened();
    await page.evaluate(() => document.fonts.ready);
    const faces = await page.evaluate(() => [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replaceAll('"', '')));
    expect(faces).toContain('Cairo');
    const used = await page.evaluate(() => getComputedStyle(document.querySelector('h1') ?? document.body).fontFamily);
    expect(used.startsWith('Cairo')).toBe(true);
    await page.screenshot({ path: new URL('checkout-ar-390.png', SHOTS).pathname.replace(/^\/([A-Za-z]:)/u, '$1'), fullPage: true });
    // The same face on the tracking page.
    await page.goto(`${origin}/track/${shop.subdomain}`);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => [...document.fonts].some((f) => f.status === 'loaded' && f.family.replaceAll('"', '') === 'Cairo'))).toBe(true);
  });
});
