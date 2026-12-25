// The steps of the merchant's and the shopper's journey (UI-3), shared by every browser test that walks it: the plain
// journey, the same journey on two instances (SCL-3) and with one instance stopped in the middle (SCL-4). Each step
// asserts what is drawn, in Arabic, and waits on a condition, never on time.
import { expect } from 'vitest';
import type { Page } from 'playwright';
import type { Arabfy } from './boot.ts';

export const PASSWORD = 'correct horse battery';
export const STORE_NAME = 'متجر الشموع';
export const PRODUCT_TITLE_AR = 'شمعة اللافندر';
export const PRODUCT_HANDLE = 'lavender-candle';
const PRODUCT_TITLE_EN = 'Lavender candle';
const PRODUCT_PRICE = '45.00';
const STOCK = 7;
const ZONE_NAME = 'الرياض';
export const SHOPPER = { name: 'سعد العتيبي', phone: '+966501234567', city: 'الرياض', address: 'شارع الملك فهد، مبنى 12' };

export interface OpenStore {
  readonly storeId: string;
  readonly subdomain: string;
  readonly storeOrigin: string;
}

/** Records what a page does wrong: a script error or a server error on any request. */
export function watch(page: Page, who: string, problems: string[], serverErrors: string[]): void {
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (error) => problems.push(`${who} pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) serverErrors.push(`${who} ${String(response.status())} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
}

export async function signUp(merchant: Page, arabfy: Arabfy, email: string): Promise<void> {
  await merchant.goto(`${arabfy.origin}/`);
  await merchant.click('#ld-signup');
  await merchant.waitForSelector('#auth:not(.hidden)');
  expect(await merchant.textContent('#auth-submit')).toContain('أنشئ حسابك');
  await merchant.fill('#email', email);
  await merchant.fill('#password', PASSWORD);
  await merchant.click('#auth-submit');
  await merchant.waitForSelector('#step-codes:not(.hidden)');
  const codes = (await merchant.textContent('#codes-list'))?.split(/\s+/u).filter((line) => line !== '') ?? [];
  expect(codes).toHaveLength(5);
  await merchant.click('#codes-done');
  await merchant.waitForSelector('#view-dashboard:not(.hidden)');
  expect(await merchant.evaluate(() => localStorage.getItem('nobel.session'))).toMatch(/^.{20,}$/u);
  // The confirmation mail goes to the log in this build; the link in it is what this statement does.
  await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [email]);
}

/** A store from the «سوق» ready theme through the page's form; a platform admin's review is stood in for by the update. */
export async function startStore(merchant: Page, arabfy: Arabfy): Promise<OpenStore> {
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
  const storeId = /#\/p\/([0-9a-f-]{36})/u.exec(merchant.url())?.[1] ?? '';
  expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  const row = await arabfy.admin.query<{ subdomain: string; status: string }>('SELECT subdomain, status FROM stores WHERE id = $1', [storeId]);
  const subdomain = row.rows[0]?.subdomain ?? '';
  expect(subdomain).not.toBe('');
  expect(row.rows[0]?.status).toBe('pending_review');
  await arabfy.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [storeId]);
  const versions = await arabfy.admin.query<{ status: string }>('SELECT status FROM theme_versions WHERE store_id = $1', [storeId]);
  expect(versions.rows.map((r) => r.status)).toEqual(['published']);
  return { storeId, subdomain, storeOrigin: arabfy.storeOrigin(subdomain) };
}

export async function shopperSeesStore(shopper: Page, store: OpenStore): Promise<void> {
  await shopper.goto(`${store.storeOrigin}/`);
  await expect.poll(() => shopper.title()).toContain(STORE_NAME);
  expect(await shopper.locator('body').innerText()).toContain(STORE_NAME);
}

export async function addDeliveryZone(merchant: Page, arabfy: Arabfy, storeId: string): Promise<void> {
  await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/shipping`);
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
}

export async function publishProduct(merchant: Page, arabfy: Arabfy, storeId: string): Promise<void> {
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
}

export async function addToCart(shopper: Page, store: OpenStore): Promise<void> {
  await shopper.goto(`${store.storeOrigin}/products/${PRODUCT_HANDLE}`);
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
}

/** From the cart to the checkout page, its form filled, the order not yet placed. */
export async function fillCheckout(shopper: Page): Promise<void> {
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
}

/** Presses «تأكيد الطلب» and returns the tracking page's address. */
export async function placeOrder(shopper: Page): Promise<string> {
  await shopper.getByRole('button', { name: 'تأكيد الطلب' }).click();
  await shopper.waitForURL(/\/o\/[^/]+\/[A-Za-z0-9_-]{22}(\?lang=(ar|en))?$/u);
  return shopper.url();
}

/** The tracking page right after the order: thanks, the number, waiting for the store. Returns the order number. */
export async function readTracking(shopper: Page): Promise<string> {
  await shopper.getByText('شكرًا لك، استلمنا طلبك.').waitFor();
  const text = await shopper.locator('body').innerText();
  expect(text).toContain('استلمنا طلبك وننتظر تأكيد المتجر');
  expect(text).toContain(PRODUCT_TITLE_AR);
  expect(text).not.toContain(SHOPPER.address);
  const number = /طلب رقم\s*[#:]?\s*(\d+)/u.exec(text)?.[1] ?? '';
  expect(number).not.toBe('');
  return number;
}

export async function openOrder(merchant: Page, arabfy: Arabfy, storeId: string, orderNumber: string): Promise<void> {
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
}

export async function confirmOrder(merchant: Page, arabfy: Arabfy, storeId: string): Promise<void> {
  await merchant.getByRole('button', { name: 'أكّد الطلب' }).click();
  await merchant.getByText('مؤكد', { exact: true }).first().waitFor();
  await expect.poll(async () => (await arabfy.admin.query<{ status: string }>('SELECT status FROM orders WHERE store_id = $1', [storeId])).rows[0]?.status).toBe('confirmed');
  // The server's own list of what may be done next has moved on: confirming is gone, preparing is offered.
  await merchant.getByRole('button', { name: 'ابدأ التجهيز' }).waitFor();
  expect(await merchant.getByRole('button', { name: 'أكّد الطلب' }).count()).toBe(0);
}

export async function trackingSaysConfirmed(shopper: Page, trackingUrl: string): Promise<void> {
  await shopper.goto(trackingUrl);
  await expect.poll(() => shopper.locator('body').innerText()).toContain('أكّد المتجر طلبك');
  expect(await shopper.locator('body').innerText()).not.toContain('وننتظر تأكيد المتجر');
}
