// The panel's home with numbers, the general settings of the store, and the panel on a phone, in real Chromium
// (spec 13.4, 13.6; audit items 2, 3 and 18). The numbers themselves are proved against the database in
// test/overview; here the screens draw what the endpoint answers (the answer is set per test with page.route) and the
// cards open the list they count. The settings run against the real server: a save reaches the profile the
// storefront reads. Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StoreProfile } from '../../apps/panel/src/api/home-schemas.ts';
import { formatMinor } from '../../apps/panel/src/lib/money.ts';
import { formatMoneyFor } from '../../src/kernel/money/display.ts';
import { money } from '../../src/kernel/money/money.ts';
import { picture } from '../media/real.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const STORE = 'متجر الأرقام';

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];

/** What the overview endpoint answers; each test sets it. `status` other than 200 makes the answer a refusal. */
const overview = {
  status: 200,
  body: {} as unknown,
};
const FULL = {
  currency: 'SAR',
  timeZone: 'Asia/Riyadh',
  lateAfterHours: 12,
  awaiting: { count: 3, late: 1 },
  orders: { today: { minor: '9000', orders: 2 }, week: { minor: '31000', orders: 6 } },
  sales: { today: { minor: '4500', orders: 1 }, week: { minor: '23750', orders: 4 } },
  setup: { product: true, zone: true, payment: true, published: true },
  lowStock: {
    count: 2,
    items: [
      { variantId: 'v1', productId: 'p1', productTitleAr: 'قميص', productTitleEn: 'Shirt', variantTitleAr: 'كبير', variantTitleEn: 'Large', available: 0, threshold: 3 },
      { variantId: 'v2', productId: 'p2', productTitleAr: 'كوب', productTitleEn: 'Mug', variantTitleAr: '', variantTitleEn: '', available: 2, threshold: 3 },
    ],
  },
};
const orderQueries: string[] = [];

function json(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/status of 403/u.test(message.text()) && !/status of 500/u.test(message.text())) problems.push(`console: ${message.text()}`);
  });
  await page.route('**/v1/stores/*/overview', (route) => json(route, overview.status, overview.body));
  // The panel rig has no orders routes: the list a card opens is answered here, and the query it asked is kept.
  await page.route('**/v1/stores/*/sales/orders?*', (route) => {
    orderQueries.push(new URL(route.request().url()).search);
    return json(route, 200, { items: [], limit: 50 });
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function call<T>(method: 'GET' | 'PUT', path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  const text = await page.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', {
        method: verb,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(payload === undefined ? {} : { body: payload }),
      });
      return reply.text();
    },
    [method, `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
  return schema.parse(JSON.parse(text));
}

async function openPanel(area: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}${area === '' ? '' : `/${area}`}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

async function noHorizontalScroll(): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'the screen scrolls sideways').toBeLessThanOrEqual(client ?? 0);
}

describe('set-up', () => {
  it('registers a merchant, makes a store and finds it in the panel', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'home@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', STORE);
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: STORE }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  });
});

describe('the home with numbers', () => {
  it('shows the seven numbers, the money the way the storefront writes it', async () => {
    overview.status = 200;
    overview.body = FULL;
    await openPanel('');
    const cards = page.getByRole('region', { name: 'ملخص المتجر' });
    await cards.waitFor();
    expect(await cards.locator('[data-card="pending"] .stat-value').textContent()).toBe('3');
    expect(await cards.locator('[data-card="late"] .stat-value').textContent()).toBe('1');
    expect(await cards.locator('[data-card="low"] .stat-value').textContent()).toBe('2');
    const today = await cards.locator('[data-card="today"] .stat-value').textContent();
    const week = await cards.locator('[data-card="week"] .stat-value').textContent();
    expect(today).toBe(formatMoneyFor(money(4500n, 'SAR'), 'ar'));
    expect(week).toBe(formatMoneyFor(money(23750n, 'SAR'), 'ar'));
    expect(today).toBe(formatMinor('4500', 'SAR', 'ar'));
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}home-cards.ar.png`, fullPage: true });
  });

  it('writes the amounts in English as the storefront does', async () => {
    await openPanel('', 'en');
    const today = await page.locator('[data-card="today"] .stat-value').textContent();
    expect(today).toBe(formatMoneyFor(money(4500n, 'SAR'), 'en'));
    expect(await page.getByRole('link', { name: /Orders awaiting confirmation: 3/u }).count()).toBe(1);
  });

  it('opens the orders waiting for confirmation from its card, already filtered', async () => {
    await openPanel('');
    orderQueries.length = 0;
    await page.locator('[data-card="pending"]').click();
    await page.waitForURL(/\/orders\?show=pending$/u);
    await page.getByLabel('حالة الطلب').waitFor();
    expect(await page.getByLabel('حالة الطلب').inputValue()).toBe('pending_confirmation');
    await expect.poll(() => orderQueries.at(-1) ?? '').toContain('status=pending_confirmation');
  });

  it('opens the late ones from the late card, with the late filter on', async () => {
    await openPanel('');
    orderQueries.length = 0;
    await page.locator('[data-card="late"]').click();
    await page.waitForURL(/\/orders\?show=late$/u);
    await page.getByLabel('تأخرت عن التأكيد أكثر من 12 ساعة').waitFor();
    expect(await page.getByLabel('تأخرت عن التأكيد أكثر من 12 ساعة').isChecked()).toBe(true);
    await expect.poll(() => orderQueries.at(-1) ?? '').toContain('lateConfirm=true');
    expect(orderQueries.at(-1)).not.toContain('status=');
  });

  it('opens the collected orders from the sales cards', async () => {
    for (const card of ['today', 'week']) {
      await openPanel('');
      orderQueries.length = 0;
      await page.locator(`[data-card="${card}"]`).click();
      await page.waitForURL(/\/orders\?show=collected$/u);
      await page.getByLabel('حالة الدفع').waitFor();
      expect(await page.getByLabel('حالة الدفع').inputValue()).toBe('collected');
      await expect.poll(() => orderQueries.at(-1) ?? '').toContain('paymentStatus=collected');
    }
  });

  it('opens the products running low, each with its product, the gone one marked', async () => {
    await openPanel('');
    await page.locator('[data-card="low"]').click();
    await page.waitForURL(/\/low-stock$/u);
    const table = page.getByRole('table', { name: 'منتجات قاربت النفاد' });
    await table.waitFor();
    expect(await table.locator('tbody tr').count()).toBe(2);
    expect(await table.locator('tbody tr').first().textContent()).toContain('قميص');
    expect(await table.locator('tbody tr').first().textContent()).toContain('نفد');
    expect(await table.getByRole('link', { name: 'قميص' }).getAttribute('href')).toBe(`#/stores/${storeId}/products/p1`);
    await noHorizontalScroll();
  });

  it('says so when nothing runs low, and when the store has no number yet', async () => {
    overview.body = { ...FULL, awaiting: { count: 0, late: 0 }, orders: { today: { minor: '0', orders: 0 }, week: { minor: '0', orders: 0 } }, sales: { today: { minor: '0', orders: 0 }, week: { minor: '0', orders: 0 } }, lowStock: { count: 0, items: [] } };
    await openPanel('low-stock');
    await page.getByText('لا منتج قارب النفاد').waitFor();
    await openPanel('');
    expect(await page.locator('[data-card="pending"] .stat-value').textContent()).toBe('0');
    expect(await page.locator('[data-card="today"] .stat-value').textContent()).toBe(formatMinor('0', 'SAR', 'ar'));
    expect(await page.locator('[data-card].urgent').count()).toBe(0);
  });

  it('has no cards, and still every door, for a staff member who may not read orders', async () => {
    overview.status = 403;
    overview.body = { code: 'actor.scope_missing', message: 'ليس لديك صلاحية' };
    await openPanel('');
    await page.getByRole('link', { name: /المنتجات/u }).first().waitFor();
    expect(await page.getByRole('region', { name: 'ملخص المتجر' }).count()).toBe(0);
    expect(await page.getByRole('alert').count()).toBe(0);
  });

  it('shows a failure with a retry, then the numbers when it works again', async () => {
    overview.status = 500;
    overview.body = { code: 'internal', message: 'تعذّر' };
    await openPanel('');
    await page.getByRole('button', { name: 'أعد المحاولة' }).waitFor();
    overview.status = 200;
    overview.body = FULL;
    await page.getByRole('button', { name: 'أعد المحاولة' }).click();
    await page.locator('[data-card="pending"]').waitFor();
  });

  it('answers for real: the server\'s own overview of a new store is zero', async () => {
    // The routes above belong to this page; a second page of the same session asks the server itself.
    const direct = await context.newPage();
    await direct.goto(`${rig.origin}/panel/`);
    const answer = await direct.evaluate(async (url) => {
      const reply = await fetch(url, { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } });
      return { status: reply.status, cache: reply.headers.get('cache-control'), body: (await reply.json()) as unknown };
    }, `/v1/stores/${storeId}/overview`);
    await direct.close();
    expect(answer.status).toBe(200);
    expect(answer.cache).toBe('no-store');
    expect(answer.body).toMatchObject({ currency: expect.any(String), awaiting: { count: 0, late: 0 }, orders: { today: { minor: '0', orders: 0 }, week: { minor: '0', orders: 0 } }, sales: { today: { minor: '0' }, week: { minor: '0' } }, setup: { product: false, zone: false, payment: false, published: false }, lowStock: { count: 0 } });
  });
});

describe('the general settings', () => {
  it('shows the names, the currency with the reason it is fixed, and the address of the store', async () => {
    await openPanel('general');
    await page.getByRole('heading', { name: 'بيانات المتجر', level: 2 }).waitFor();
    expect(await page.getByLabel('اسم المتجر بالعربية').inputValue()).toBe(STORE);
    const profile = await call('GET', '/profile', StoreProfile);
    expect(profile.currencyLocked).toBe(true);
    await page.getByText('لا تتغيّر العملة بعد إنشاء المتجر').waitFor();
    expect(await page.getByRole('textbox', { name: 'العملة' }).count() + (await page.getByRole('combobox', { name: 'العملة' }).count())).toBe(0);
    expect(await page.getByRole('textbox', { name: 'عنوان المتجر' }).inputValue()).toBe(profile.address);
    expect(profile.address).toMatch(new RegExp(`^http://${profile.subdomain}\\.`, 'u'));
    expect(await page.getByRole('link', { name: 'افتح المتجر' }).getAttribute('href')).toBe(profile.address);
    expect(await page.getByRole('link', { name: 'عدّل تصميم المتجر' }).getAttribute('href')).toBe(`/#/p/${storeId}`);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}general.ar.png`, fullPage: true });
  });

  it('copies the address to the clipboard', async () => {
    await page.getByRole('button', { name: 'انسخ العنوان' }).click();
    await page.getByText('نُسخ عنوان المتجر').waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(await page.getByRole('textbox', { name: 'عنوان المتجر' }).inputValue());
  });

  it('refuses a store with no name and no language, in the form, before it asks the server', async () => {
    await page.getByLabel('اسم المتجر بالعربية').fill('');
    await page.getByRole('button', { name: 'احفظ بيانات المتجر' }).click();
    await page.getByText('اكتب اسم المتجر بلغة واحدة على الأقل.').waitFor();
    await page.getByLabel('اسم المتجر بالعربية').fill('متجر الورد');
    await page.getByLabel('العربية', { exact: true }).uncheck();
    await page.getByLabel('الإنجليزية', { exact: true }).uncheck();
    await page.getByRole('button', { name: 'احفظ بيانات المتجر' }).click();
    await page.getByText('اختر لغة واحدة على الأقل.').waitFor();
    expect((await call('GET', '/profile', StoreProfile)).nameAr).toBe(STORE);
  });

  it('saves the names, the descriptions, the languages and a logo uploaded from here, and the server has them', async () => {
    await openPanel('general');
    await page.getByLabel('اسم المتجر بالعربية').fill('ورد الشام');
    await page.getByLabel('اسم المتجر بالإنجليزية').fill('Sham Roses');
    await page.getByLabel('وصف المتجر بالعربية').fill('ورد طبيعي يصل إلى بابك');
    await page.getByLabel('وصف المتجر بالإنجليزية').fill('Fresh flowers to your door');
    await page.getByLabel('اللغة الأساسية').selectOption('en');
    await page.getByLabel('ارفع صورة الشعار').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(await picture('png', 64, 64)) });
    const preview = page.getByRole('img', { name: 'شعار المتجر الحالي' });
    await preview.waitFor();
    await expect.poll(() => preview.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'احفظ بيانات المتجر' }).click();
    await page.getByText('حُفظت بيانات المتجر وظهرت في المتجر.').waitFor();
    const saved = await call('GET', '/profile', StoreProfile);
    expect(saved).toMatchObject({ nameAr: 'ورد الشام', nameEn: 'Sham Roses', descriptionAr: 'ورد طبيعي يصل إلى بابك', descriptionEn: 'Fresh flowers to your door', primaryLocale: 'en', locales: ['ar', 'en'] });
    expect(saved.logo?.url).toContain(rig.mediaOrigin);
    // The list of stores shows the name of the main language.
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: 'Sham Roses' }).waitFor();
  });

  it('keeps what was saved on a new visit, in English too, and takes the logo off', async () => {
    await openPanel('general', 'en');
    expect(await page.getByLabel('Store name in Arabic').inputValue()).toBe('ورد الشام');
    expect(await page.getByLabel('Main language').inputValue()).toBe('en');
    await page.getByRole('img', { name: 'The current store logo' }).waitFor();
    await page.getByRole('button', { name: 'Remove the logo' }).click();
    await page.getByRole('button', { name: 'Save store details' }).click();
    await page.getByText('Store details saved and live in your store.').waitFor();
    expect((await call('GET', '/profile', StoreProfile)).logo).toBeNull();
    await page.screenshot({ path: `${SHOTS}general.en.png`, fullPage: true });
  });

  it('keeps the main language among the offered ones', async () => {
    await openPanel('general');
    await page.getByLabel('العربية', { exact: true }).uncheck();
    expect(await page.getByLabel('اللغة الأساسية').inputValue()).toBe('en');
    expect(await page.getByLabel('اللغة الأساسية').locator('option').count()).toBe(1);
  });
});

describe('the panel on a phone', () => {
  it('has a bottom bar with five buttons and no sideways row of links', async () => {
    overview.status = 200;
    overview.body = FULL;
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanel('');
    const bar = page.getByRole('navigation', { name: 'التنقل السريع' });
    await bar.waitFor();
    expect(await bar.locator('a, button').count()).toBe(5);
    expect(await page.locator('nav.nav').isVisible()).toBe(false);
    const box = await bar.boundingBox();
    expect(box?.y ?? 0).toBeGreaterThan(800 - (box?.height ?? 0) - 2);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}phone-home.ar.png` });
  });

  it('marks the section it is in, and the bar leaves the end of the page reachable', async () => {
    await openPanel('orders');
    expect(await page.getByRole('navigation', { name: 'التنقل السريع' }).getByRole('link', { name: 'الطلبات' }).getAttribute('aria-current')).toBe('page');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const last = page.locator('main').last();
    const barTop = (await page.getByRole('navigation', { name: 'التنقل السريع' }).boundingBox())?.y ?? 0;
    const mainBottom = (await last.boundingBox())?.y ?? 0;
    expect(mainBottom + (await last.evaluate((el) => el.getBoundingClientRect().height))).toBeGreaterThanOrEqual(barTop - 1);
  });

  it('opens a menu with every section, closes it with Escape, and leaves it when a section is chosen', async () => {
    await openPanel('');
    await page.getByRole('button', { name: 'المزيد' }).click();
    const menu = page.getByRole('dialog', { name: 'كل أقسام المتجر' });
    await menu.waitFor();
    expect(await menu.getByRole('link').count()).toBeGreaterThanOrEqual(12);
    const widest = await menu.evaluate((el) => el.getBoundingClientRect().width);
    expect(widest).toBeLessThanOrEqual(390);
    await page.screenshot({ path: `${SHOTS}phone-menu.ar.png` });
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'المزيد' }).click();
    await menu.getByRole('link', { name: 'بيانات المتجر' }).click();
    await page.waitForURL(/\/general$/u);
    await menu.waitFor({ state: 'detached' });
    expect(await page.getByRole('button', { name: 'المزيد' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('is the sidebar again on a wide screen, with no bar', async () => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPanel('');
    expect(await page.locator('nav.nav').isVisible()).toBe(true);
    expect(await page.getByRole('navigation', { name: 'التنقل السريع' }).isVisible()).toBe(false);
  });

  it('reads right to left in Arabic and left to right in English on the phone', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await openPanel('', 'en');
    await page.getByRole('button', { name: 'More' }).click();
    const menu = page.getByRole('dialog', { name: 'All store sections' });
    await menu.waitFor();
    const left = await menu.evaluate((el) => el.getBoundingClientRect().left);
    expect(left).toBe(0);
    await openPanel('');
    await page.getByRole('button', { name: 'المزيد' }).click();
    const rightEdge = await page.getByRole('dialog', { name: 'كل أقسام المتجر' }).evaluate((el) => window.innerWidth - el.getBoundingClientRect().right);
    expect(rightEdge).toBe(0);
  });
});

describe('the whole run', () => {
  it('logged no console error and no page error', () => {
    expect(problems).toEqual([]);
  });
});
