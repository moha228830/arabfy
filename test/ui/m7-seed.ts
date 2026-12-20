// The merchant and the shopper of the m7 browser tests, made the way the journey makes them (test/e2e):
// sign up in the page, open a store from a ready theme, add a zone and a stocked product in the panel, and let
// a shopper in another context place a cash order. Every step waits on what is drawn, never on time.
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Arabfy } from '../e2e/boot.ts';

export const PASSWORD = 'correct horse battery';
export const PRODUCT_TITLE_AR = 'شمعة اللافندر';
const PRODUCT_HANDLE = 'lavender-candle';
const SHOPPER = { name: 'سعد العتيبي', phone: '+966501234567', city: 'الرياض', address: 'شارع الملك فهد، مبنى 12' };

export interface Seeded {
  readonly email: string;
  readonly storeId: string;
  readonly subdomain: string;
  readonly storeOrigin: string;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly orderNumber: string;
}

/** Watches a page: script errors and 5xx answers are collected so a test can say there were none. */
export function watch(page: Page, who: string, problems: string[]): void {
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(`${who} pageerror: ${error.message}`));
  page.on('response', (response) => {
    if (response.status() >= 500) problems.push(`${who} ${String(response.status())} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
}

export async function seedMerchant(arabfy: Arabfy, browser: Browser, email: string, problems: string[], withOrder: boolean, activate = true): Promise<Seeded> {
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  const merchant = await context.newPage();
  watch(merchant, 'merchant', problems);
  await merchant.goto(`${arabfy.origin}/`);
  await merchant.click('#ld-signup');
  await merchant.waitForSelector('#auth:not(.hidden)');
  await merchant.fill('#email', email);
  await merchant.fill('#password', PASSWORD);
  await merchant.click('#auth-submit');
  await merchant.waitForSelector('#step-codes:not(.hidden)');
  await merchant.click('#codes-done');
  await merchant.waitForSelector('#view-dashboard:not(.hidden)');
  await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [email]);

  await merchant.click('#home-all-templates');
  await merchant.waitForSelector('#view-sanono:not(.hidden)');
  const card = merchant.locator('.sanono-card.sanono-live', { has: merchant.getByRole('heading', { name: 'الأساسي' }) });
  await card.getByRole('button', { name: 'ابدأ', exact: true }).click();
  await merchant.getByRole('heading', { name: 'إعدادات موقعك الأولية' }).waitFor();
  const sheet = merchant.locator('.sanono-sheet');
  await sheet.getByLabel('اسم المتجر').fill('متجر الشموع');
  await sheet.getByLabel('الدولة').selectOption('SA');
  await sheet.getByLabel('واتساب', { exact: true }).fill('0501234567');
  await sheet.getByLabel('الإيميل').fill(email);
  await sheet.getByLabel('كلمة المرور').fill(PASSWORD);
  await sheet.getByRole('button', { name: 'استخدم مجانًا' }).click();
  await merchant.waitForURL(/#\/p\/[0-9a-f-]{36}/u);
  const storeId = /#\/p\/([0-9a-f-]{36})/u.exec(merchant.url())?.[1] ?? '';
  const row = await arabfy.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [storeId]);
  const subdomain = row.rows[0]?.subdomain ?? '';
  if (activate) await arabfy.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [storeId]);
  const storeOrigin = arabfy.storeOrigin(subdomain);
  let orderNumber = '';
  if (withOrder) {
    await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/settings`);
    await merchant.reload();
    await merchant.getByRole('heading', { name: 'مناطق التوصيل' }).waitFor();
    const form = merchant.getByRole('form', { name: 'منطقة جديدة' });
    await form.getByLabel('اسم المنطقة بالعربية').fill('الرياض');
    await form.getByLabel('اسم المنطقة بالإنجليزية').fill('Riyadh');
    await form.getByLabel('رسوم التوصيل').fill('10');
    await form.getByRole('button', { name: 'أضف المنطقة' }).click();
    await merchant.getByRole('table', { name: 'مناطق التوصيل' }).getByText('الرياض').waitFor();

    await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/products/new`);
    await merchant.waitForSelector('form[aria-label="بيانات المنتج"]');
    await merchant.getByLabel('العنوان بالعربية').fill(PRODUCT_TITLE_AR);
    await merchant.getByLabel('العنوان بالإنجليزية').fill('Lavender candle');
    await merchant.getByLabel('رابط المنتج').fill(PRODUCT_HANDLE);
    await merchant.getByRole('button', { name: 'أنشئ المنتج' }).click();
    await merchant.waitForURL(/#\/stores\/[^/]+\/products\/[^/]+$/u);
    await merchant.getByLabel('السعر الأساسي').fill('45.00');
    await merchant.getByRole('button', { name: 'أنشئ المتغيرات' }).click();
    await merchant.getByRole('table', { name: 'المخزون' }).locator('tbody tr').first().locator('input').first().fill('7');
    await merchant.getByRole('button', { name: 'احفظ المخزون' }).click();
    await merchant.getByText('حُفظ المخزون').waitFor();
    await merchant.getByRole('button', { name: 'انشر المنتج' }).click();
    await merchant.getByText('منشور', { exact: true }).first().waitFor();

    const shopperContext = await browser.newContext({ locale: 'ar', viewport: { width: 390, height: 844 } });
    const shopper = await shopperContext.newPage();
    watch(shopper, 'shopper', problems);
    await shopper.goto(`${storeOrigin}/products/${PRODUCT_HANDLE}`);
    await shopper.getByRole('button', { name: 'أضف إلى السلة' }).click();
    await shopper.waitForURL(/\/cart/u);
    await shopper.getByRole('button', { name: 'إتمام الطلب' }).click();
    await shopper.waitForURL(/checkout\.stores\.localhost:\d+\/c\//u);
    await shopper.getByLabel('الاسم', { exact: true }).fill(SHOPPER.name);
    await shopper.getByLabel('رقم الجوال').fill(SHOPPER.phone);
    await shopper.getByLabel('المدينة').fill(SHOPPER.city);
    await shopper.getByLabel('العنوان', { exact: true }).fill(SHOPPER.address);
    await shopper.getByLabel('الدفع عند الاستلام').check();
    await shopper.getByRole('button', { name: 'تأكيد الطلب' }).click();
    await shopper.waitForURL(/\/o\/[^/]+\/[A-Za-z0-9_-]{22}$/u);
    const text = await shopper.locator('body').innerText();
    orderNumber = /طلب رقم\s*[#:]?\s*(\d+)/u.exec(text)?.[1] ?? '';
    await shopperContext.close();
  }
  return { email, storeId, subdomain, storeOrigin, context, page: merchant, orderNumber };
}
