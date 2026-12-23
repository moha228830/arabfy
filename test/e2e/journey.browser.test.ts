// UI-3 (spec 13.6): the whole journey of a merchant and a shopper in real Chromium, over the real program
// (`startApplication`, its listeners, Postgres, the storefront and checkout hosts). Nothing is paid: the studio
// runs on the fake engine and a scripted workshop (boot.ts).
//
//   sign up in the page -> a store from a ready theme -> a delivery zone and a product with stock in the panel
//   -> a shopper (another browser context) adds it to the cart and checks out, cash on delivery
//   -> the merchant sees the order waiting and confirms it in the panel -> the shopper's tracking page says confirmed.
//
// Every step asserts what is drawn (text, address), in Arabic, and waits on a condition, never on time.
// Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'journey-merchant@example.com';
const PASSWORD = 'correct horse battery';
const STORE_NAME = 'متجر الشموع';
const PRODUCT_TITLE_AR = 'شمعة اللافندر';
const PRODUCT_TITLE_EN = 'Lavender candle';
const PRODUCT_HANDLE = 'lavender-candle';
const PRODUCT_PRICE = '45.00';
const STOCK = 7;
const ZONE_NAME = 'الرياض';
const SHOPPER = { name: 'سعد العتيبي', phone: '+966501234567', city: 'الرياض', address: 'شارع الملك فهد، مبنى 12' };

let arabfy: Arabfy;
let browser: Browser;
let merchantContext: BrowserContext;
let shopperContext: BrowserContext;
let merchant: Page;
let shopper: Page;
let storeId = '';
let subdomain = '';
let storeOrigin = '';
let trackingUrl = '';
let orderNumber = '';
const problems: string[] = [];
const serverErrors: string[] = [];

function watch(page: Page, who: string): void {
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) => problems.push(`${who} pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) serverErrors.push(`${who} ${String(response.status())} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
}

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  merchantContext = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  shopperContext = await browser.newContext({ locale: 'ar', viewport: { width: 390, height: 844 } });
  merchant = await merchantContext.newPage();
  shopper = await shopperContext.newPage();
  watch(merchant, 'merchant');
  watch(shopper, 'shopper');
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

describe('UI-3: a merchant opens a store and a shopper’s order is confirmed', () => {
  it('signs up in the page and is shown five recovery codes', async () => {
    await merchant.goto(`${arabfy.origin}/`);
    await merchant.click('#ld-signup');
    await merchant.waitForSelector('#auth:not(.hidden)');
    expect(await merchant.textContent('#auth-submit')).toContain('أنشئ حسابك');
    await merchant.fill('#email', EMAIL);
    await merchant.fill('#password', PASSWORD);
    await merchant.click('#auth-submit');
    await merchant.waitForSelector('#step-codes:not(.hidden)');
    const codes = (await merchant.textContent('#codes-list'))?.split(/\s+/u).filter((line) => line !== '') ?? [];
    expect(codes).toHaveLength(5);
    await merchant.click('#codes-done');
    await merchant.waitForSelector('#view-dashboard:not(.hidden)');
    expect(await merchant.evaluate(() => localStorage.getItem('nobel.session'))).toMatch(/^.{20,}$/u);
    // The confirmation mail goes to the log in this build; the link in it is what this statement does.
    await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [EMAIL]);
  });

  it('starts a store from a ready theme through the page’s form, and lands in its editor', async () => {
    await merchant.click('#home-all-templates');
    await merchant.waitForSelector('#view-sanono:not(.hidden)');
    const card = merchant.locator('.sanono-card.sanono-live', { has: merchant.getByRole('heading', { name: 'سوق' }) });
    await card.getByRole('button', { name: 'ابدأ', exact: true }).click();
    await merchant.getByRole('heading', { name: 'ابدأ متجرك' }).waitFor();
    const sheet = merchant.locator('.sanono-sheet');
    await sheet.getByLabel('اسم المتجر').fill(STORE_NAME);
    await sheet.getByLabel('الدولة').selectOption('SA');
    await sheet.getByLabel('واتساب', { exact: true }).fill('0501234567');
    await sheet.getByRole('button', { name: 'استخدم مجانًا' }).click();
    await merchant.waitForURL(/#\/p\/[0-9a-f-]{36}/u);
    storeId = /#\/p\/([0-9a-f-]{36})/u.exec(merchant.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
    const row = await arabfy.admin.query<{ subdomain: string; status: string }>('SELECT subdomain, status FROM stores WHERE id = $1', [storeId]);
    subdomain = row.rows[0]?.subdomain ?? '';
    expect(subdomain).not.toBe('');
    // A platform admin's review lets the store appear to the public (stores/lifecycle); it is not what this journey is about.
    expect(row.rows[0]?.status).toBe('pending_review');
    await arabfy.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [storeId]);
    storeOrigin = arabfy.storeOrigin(subdomain);
    const versions = await arabfy.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1', [storeId]);
    expect(versions.rows.map((r) => r.status)).toEqual(['published']);
  });

  it('shows the new store to a shopper at its own address, with its name', async () => {
    await shopper.goto(`${storeOrigin}/`);
    await expect.poll(() => shopper.title()).toContain(STORE_NAME);
    expect(await shopper.locator('body').innerText()).toContain(STORE_NAME);
  });

  it('adds a delivery zone in the panel’s settings, or no shopper could finish an order', async () => {
    await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/settings`);
    await merchant.reload();
    await merchant.getByRole('heading', { name: 'مناطق التوصيل' }).waitFor();
    await merchant.getByText('لا مناطق توصيل بعد').waitFor();
    const form = merchant.getByRole('form', { name: 'منطقة جديدة' });
    await form.getByLabel('اسم المنطقة بالعربية').fill(ZONE_NAME);
    await form.getByLabel('اسم المنطقة بالإنجليزية').fill('Riyadh');
    await form.getByLabel('رسوم التوصيل').fill('10');
    await form.getByRole('button', { name: 'أضف المنطقة' }).click();
    await merchant.getByText('أُضيفت المنطقة').waitFor();
    await merchant.getByRole('table', { name: 'مناطق التوصيل' }).getByText(ZONE_NAME).waitFor();
  });

  it('makes a product with a price and stock in the panel, and publishes it', async () => {
    await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/products/new`);
    await merchant.waitForSelector('form[aria-label="بيانات المنتج"]');
    await merchant.getByLabel('العنوان بالعربية').fill(PRODUCT_TITLE_AR);
    await merchant.getByLabel('العنوان بالإنجليزية').fill(PRODUCT_TITLE_EN);
    await merchant.getByLabel('رابط المنتج').fill(PRODUCT_HANDLE);
    await merchant.getByRole('button', { name: 'أنشئ المنتج' }).click();
    await merchant.waitForURL(/#\/stores\/[^/]+\/products\/[^/]+$/u);
    await merchant.getByLabel('السعر الأساسي').fill(PRODUCT_PRICE);
    await merchant.getByRole('button', { name: 'أنشئ المتغيرات' }).click();
    await merchant.getByRole('table', { name: 'المخزون' }).locator('tbody tr').first().waitFor();
    await merchant.getByRole('table', { name: 'المخزون' }).locator('tbody tr').first().locator('input').first().fill(String(STOCK));
    await merchant.getByRole('button', { name: 'احفظ المخزون' }).click();
    await merchant.getByText('حُفظ المخزون').waitFor();
    await merchant.getByRole('button', { name: 'انشر المنتج' }).click();
    await merchant.getByText('منشور', { exact: true }).first().waitFor();
    const stock = await arabfy.admin.query<{ n: string }>('SELECT coalesce(sum(available), 0)::text AS n FROM inventory_levels WHERE store_id = $1', [storeId]);
    expect(stock.rows[0]?.n).toBe(String(STOCK));
  });

  it('lets the shopper open the product and put it in the cart', async () => {
    await shopper.goto(`${storeOrigin}/products/${PRODUCT_HANDLE}`);
    await shopper.getByRole('heading', { name: PRODUCT_TITLE_AR }).waitFor();
    expect(await shopper.locator('.price__now[data-price-now]').innerText()).toContain('45');
    await shopper.getByRole('button', { name: 'أضف إلى السلة' }).click();
    // The product stays on screen and the cart opens beside it (design system section 3); the cart page is one press away.
    await shopper.waitForSelector('#cart-drawer.is-open');
    expect(await shopper.locator('#cart-drawer .line__name').innerText()).toContain(PRODUCT_TITLE_AR);
    await shopper.locator('#cart-drawer').getByRole('link', { name: 'عرض السلة' }).click();
    await shopper.waitForURL(/\/cart/u);
    await shopper.getByRole('heading', { name: 'سلتك' }).waitFor();
    expect(await shopper.locator('.cart__items').innerText()).toContain(PRODUCT_TITLE_AR);
    expect(await shopper.locator('.cart__subtotal').innerText()).toContain('45');
  });

  it('checks out with cash on delivery on the checkout page, with no script', async () => {
    await shopper.getByRole('button', { name: 'إتمام الطلب' }).click();
    await shopper.waitForURL(/checkout\.stores\.localhost:\d+\/c\//u);
    await shopper.getByRole('heading', { name: 'إتمام الطلب' }).waitFor();
    expect(await shopper.locator('.lines').innerText()).toContain(PRODUCT_TITLE_AR);
    expect(await shopper.locator('script').count()).toBe(0);
    await shopper.getByLabel('الاسم', { exact: true }).fill(SHOPPER.name);
    await shopper.getByLabel('رقم الجوال').fill(SHOPPER.phone);
    await shopper.getByLabel('المدينة').fill(SHOPPER.city);
    await shopper.getByLabel('العنوان', { exact: true }).fill(SHOPPER.address);
    // The server's own totals: 45.00 for the candle and the zone's 10.00 for delivery.
    expect(await shopper.locator('.totals').innerText()).toContain('55');
    await shopper.getByRole('button', { name: 'تأكيد الطلب' }).click();
    await shopper.waitForURL(/\/o\/[^/]+\/[A-Za-z0-9_-]{22}(\?lang=(ar|en))?$/u);
    trackingUrl = shopper.url();
  });

  it('shows the shopper the tracking page: thanks, the order number, and waiting for the store', async () => {
    await shopper.getByText('شكرًا لك، استلمنا طلبك.').waitFor();
    const text = await shopper.locator('body').innerText();
    expect(text).toContain('استلمنا طلبك وننتظر تأكيد المتجر');
    expect(text).toContain(PRODUCT_TITLE_AR);
    expect(text).not.toContain(SHOPPER.address);
    const number = /طلب رقم\s*[#:]?\s*(\d+)/u.exec(text)?.[1] ?? '';
    expect(number).not.toBe('');
    orderNumber = number;
  });

  it('shows the merchant the order, waiting for confirmation, in the panel', async () => {
    await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/orders`);
    await merchant.reload();
    await merchant.getByRole('heading', { name: 'الطلبات' }).waitFor();
    const row = merchant.getByRole('row', { name: new RegExp(SHOPPER.name, 'u') });
    await row.waitFor();
    expect(await row.innerText()).toContain('بانتظار التأكيد');
    expect(await row.innerText()).toContain(orderNumber);
    await row.getByRole('link').first().click();
    await merchant.waitForURL(/#\/stores\/[^/]+\/orders\/[0-9a-f-]{36}$/u);
    await merchant.getByRole('heading', { name: `طلب رقم ${orderNumber}` }).waitFor();
    expect(await merchant.locator('main').innerText()).toContain('بانتظار التأكيد');
  });

  it('confirms the order from the panel, and the panel then says confirmed', async () => {
    await merchant.getByRole('button', { name: 'أكّد الطلب' }).click();
    await merchant.getByText('مؤكد', { exact: true }).first().waitFor();
    await expect.poll(async () => (await arabfy.admin.query<{ status: string }>('SELECT status FROM orders WHERE store_id = $1', [storeId])).rows[0]?.status).toBe('confirmed');
    // The server's own list of what may be done next has moved on: confirming is gone, preparing is offered.
    await merchant.getByRole('button', { name: 'ابدأ التجهيز' }).waitFor();
    expect(await merchant.getByRole('button', { name: 'أكّد الطلب' }).count()).toBe(0);
  });

  it('shows the shopper, on the same tracking page, that the store confirmed the order', async () => {
    await shopper.goto(trackingUrl);
    await expect.poll(() => shopper.locator('body').innerText()).toContain('أكّد المتجر طلبك');
    expect(await shopper.locator('body').innerText()).not.toContain('وننتظر تأكيد المتجر');
  });

  it('had no script error and no server error anywhere', () => {
    expect(problems).toEqual([]);
    expect(serverErrors).toEqual([]);
  });
});
