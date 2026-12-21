// The panel's new work in real Chromium: the product list pages by the server's total, a product's pictures
// (attach from the library, upload, alt text, order, remove) without losing what was typed elsewhere on the
// page, the entry count of a content type, and the picker that replaces the box for an entry reference. Run
// in the `browser` service, against the same rig as panel.browser.test.ts; every step is also the check that
// nothing logged an error or broke the content security policy.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EntryPage, MediaPage, Product, ProductPage } from '../../apps/panel/src/api/schemas.ts';
import { picture } from '../media/real.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const STORE = 'متجر الصور';

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
let productId = '';
const problems: string[] = [];
const refused: string[] = [];

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const seen: unknown = Reflect.get(window, '__violations');
      Reflect.set(window, '__violations', [...(Array.isArray(seen) ? seen : []), `${event.violatedDirective} ${event.blockedURI}`]);
    });
  });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) refused.push(`${String(response.status())} ${response.request().method()} ${new URL(response.url()).pathname}`);
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

/** One call of /v1 as the signed-in page makes it; the answer is read through the panel's own schema. */
async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, schema: z.ZodType<T>, body?: unknown): Promise<T> {
  const text = await page.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', {
        method: verb,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(payload === undefined ? {} : { body: payload }),
      });
      return reply.text();
    },
    [method, path.startsWith('/v1/') ? path : `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
  return schema.parse(JSON.parse(text));
}

/** Stores a picture of this width in the library through the API, so the screens find it there. */
async function stock(width: number): Promise<string> {
  const bytes = [...(await picture('png', width, 12))];
  const text = await page.evaluate(
    async ([url, data]) => {
      const reply = await fetch(url ?? '', {
        method: 'POST',
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'image/png', 'x-filename': 'p.png' },
        body: new Uint8Array(data),
      });
      return reply.text();
    },
    [`/v1/stores/${storeId}/media`, bytes] as const,
  );
  return z.object({ id: z.string() }).parse(JSON.parse(text)).id;
}

/** The pictures the server holds for the product under test. */
const pictures = async (): Promise<Product['images']> => (await call('GET', `/catalog/products/${productId}`, Product)).images;

async function openPanel(area: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/${area}`);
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
    await page.fill('#email', 'gaps@example.com');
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

describe('the product list pages by the total the server gives', () => {
  it('says how many products there are in all, and moves from page to page', async () => {
    await page.evaluate(
      async ([base, count]) => {
        for (let n = 0; n < Number(count); n += 1) {
          await fetch(base ?? '', {
            method: 'POST',
            headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' },
            body: JSON.stringify({ titleEn: `Item ${String(n).padStart(2, '0')}`, handle: `item-${String(n)}` }),
          });
        }
      },
      [`/v1/stores/${storeId}/catalog/products`, '55'] as const,
    );
    expect((await call('GET', '/catalog/products?limit=1', ProductPage)).total).toBe(55);
    await openPanel('products');
    await page.getByText('عرض 1 إلى 50 من 55 منتجًا').waitFor();
    expect(await page.getByRole('table', { name: 'قائمة المنتجات' }).locator('tbody tr').count()).toBe(50);
    expect(await page.getByRole('button', { name: 'السابق' }).isDisabled()).toBe(true);
    await page.screenshot({ path: `${SHOTS}products-paged.ar.png` });
    await page.getByRole('button', { name: 'التالي' }).click();
    await page.getByText('عرض 51 إلى 55 من 55 منتجًا').waitFor();
    expect(await page.getByRole('table', { name: 'قائمة المنتجات' }).locator('tbody tr').count()).toBe(5);
    expect(await page.getByRole('button', { name: 'التالي' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'السابق' }).click();
    await page.getByText('عرض 1 إلى 50 من 55 منتجًا').waitFor();
    await noHorizontalScroll();
  });

  it('counts again for a status, and goes back to the first page when the filter changes', async () => {
    await page.getByRole('button', { name: 'التالي' }).click();
    await page.getByText('عرض 51 إلى 55 من 55 منتجًا').waitFor();
    await page.getByLabel('الحالة').selectOption('active');
    await page.getByText('لا نتائج لهذا البحث').waitFor();
    await page.getByLabel('الحالة').selectOption('draft');
    await page.getByText('عرض 1 إلى 50 من 55 منتجًا').waitFor();
  });
});

describe('the pictures of a product', () => {

  it('starts with none, and says how to add one', async () => {
    productId = (await call('POST', '/catalog/products', Product, { titleAr: 'كوب', titleEn: 'Mug', handle: 'mug-pictures' })).id;
    await stock(20);
    await stock(30);
    await openPanel(`products/${productId}`);
    await page.getByRole('heading', { name: 'الصور', exact: true }).waitFor();
    await page.getByText('لا صور بعد').waitFor();
    expect(await page.getByRole('list', { name: 'صور المنتج' }).count()).toBe(0);
  });

  it('attaches a picture of the library, shown from the media host, and takes it off the choices', async () => {
    const choices = page.getByRole('list', { name: 'صور المكتبة التي لم تُرفق بعد' }).getByRole('button');
    // The library arrives with the screen's other requests; wait for it rather than count what is drawn so far.
    await expect.poll(() => choices.count()).toBe(2);
    await page.getByRole('button', { name: 'أرفق الصورة 1 بالمنتج' }).click();
    const list = page.getByRole('list', { name: 'صور المنتج' });
    await list.waitFor();
    expect(await list.getByRole('listitem').count()).toBe(1);
    const thumb = list.locator('img').first();
    expect(await thumb.getAttribute('src')).toContain(rig.mediaOrigin);
    await expect.poll(() => thumb.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBeGreaterThan(0);
    expect(await choices.count()).toBe(1);
    const stored = await pictures();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.src).toContain(rig.mediaOrigin);
  });

  it('uploads a new picture and attaches it in one step', async () => {
    await page.getByLabel('ارفع صورة وأرفقها بالمنتج').setInputFiles({ name: 'جديدة.png', mimeType: 'image/png', buffer: Buffer.from(await picture('png', 40, 12)) });
    await expect.poll(async () => (await pictures()).length).toBe(2);
    expect(await page.getByRole('list', { name: 'صور المنتج' }).getByRole('listitem').count()).toBe(2);
    expect((await call('GET', '/media', MediaPage)).items).toHaveLength(3);
  });

  it('saves what a picture shows in both languages', async () => {
    await page.getByLabel('وصف الصورة 1 بالعربية').fill('كوب أبيض من الأمام');
    await page.getByLabel('وصف الصورة 1 بالإنجليزية').fill('White mug, front');
    await page.getByRole('button', { name: 'احفظ وصف الصورة 1' }).click();
    await page.getByText('حُفظ وصف الصورة').waitFor();
    expect((await pictures())[0]).toMatchObject({ altAr: 'كوب أبيض من الأمام', altEn: 'White mug, front' });
  });

  it('puts the pictures in order, and the first cannot go up nor the last go down', async () => {
    const before = (await pictures()).map((p) => p.id);
    expect(await page.getByRole('button', { name: 'قدّم الصورة 1' }).isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'أخّر الصورة 2' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'أخّر الصورة 1' }).click();
    await expect.poll(async () => (await pictures()).map((p) => p.id)).toEqual([before[1], before[0]]);
    // The description moved with its picture: it is the second row now.
    expect(await page.getByLabel('وصف الصورة 2 بالعربية').inputValue()).toBe('كوب أبيض من الأمام');
    await page.screenshot({ path: `${SHOTS}product-pictures.ar.png`, fullPage: true });
  });

  it('keeps what was typed in the product form when a picture changes', async () => {
    await page.getByLabel('العنوان بالإنجليزية').fill('Mug, not saved yet');
    await page.getByRole('button', { name: 'أزل الصورة 2' }).click();
    await expect.poll(async () => (await pictures()).length).toBe(1);
    expect(await page.getByLabel('العنوان بالإنجليزية').inputValue()).toBe('Mug, not saved yet');
    expect((await call('GET', `/catalog/products/${productId}`, Product)).titleEn).toBe('Mug');
  });

  it('offers the picture again once it is off, and refuses nothing it should not', async () => {
    expect(await page.getByRole('list', { name: 'صور المكتبة التي لم تُرفق بعد' }).getByRole('button').count()).toBe(2);
  });

  it('draws in English, with no Arabic in the chrome of the section, and fits a phone', async () => {
    await openPanel(`products/${productId}`, 'en');
    await page.getByRole('heading', { name: 'Pictures', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Save the description of picture 1' }).waitFor();
    const chrome = await page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby="product-images-title"] h2, section[aria-labelledby="product-images-title"] h3, section[aria-labelledby="product-images-title"] button, section[aria-labelledby="product-images-title"] label, section[aria-labelledby="product-images-title"] p')].map((n) => n.textContent ?? '').join(' '));
    expect(chrome).not.toMatch(/\p{Script=Arabic}/u);
    await page.screenshot({ path: `${SHOTS}product-pictures.en.png`, fullPage: true });
    await page.setViewportSize({ width: 360, height: 740 });
    await openPanel(`products/${productId}`);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}product-pictures.ar.360.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('a library file taken out takes its place on the product with it', async () => {
    const attached = (await pictures())[0];
    await openPanel('media');
    await page.locator('main img').first().waitFor();
    const library = await call('GET', '/media', MediaPage);
    const index = library.items.findIndex((item) => item.id === attached?.mediaId);
    await page.getByRole('button', { name: `احذف الملف ${String(index + 1)}` }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await expect.poll(async () => (await pictures()).length).toBe(0);
  });
});

describe('content types: the entry count and the entry picker', () => {
  const branchId: string[] = [];

  it('lists each type with how many entries it holds', async () => {
    await call('POST', '/content/types', z.unknown(), { handle: 'branch', nameAr: 'فرع', nameEn: 'Branch', fields: [{ key: 'city', type: 'text', labelAr: 'المدينة', labelEn: 'City', required: true }] });
    for (const city of ['جدة', 'الرياض', 'الدمام']) {
      branchId.push((await call('POST', '/content/types/branch/entries', z.object({ id: z.string() }), { status: 'active', values: { city: { ar: city } } })).id);
    }
    await call('POST', '/content/types', z.unknown(), { handle: 'empty_one', nameAr: 'فارغ', nameEn: 'Empty', fields: [] });
    await openPanel('content');
    const row = page.getByRole('row', { name: /فرع/u });
    await row.waitFor();
    expect(await page.getByRole('columnheader', { name: 'الإدخالات' }).count()).toBe(1);
    const cells = await row.getByRole('cell').allTextContents();
    expect(cells.map((c) => c.trim())).toContain('3');
    const empty = await page.getByRole('row', { name: /فارغ/u }).getByRole('cell').allTextContents();
    expect(empty.map((c) => c.trim())).toContain('0');
    await page.screenshot({ path: `${SHOTS}content-counts.ar.png` });
  });

  it('defines a field that points at entries by choosing the type, and refuses to save without one', async () => {
    await page.getByRole('link', { name: 'نوع جديد' }).click();
    await page.getByLabel('المعرّف').fill('review');
    await page.getByLabel('اسم النوع بالعربية').fill('تقييم');
    await page.getByRole('button', { name: 'أضف حقلًا' }).click();
    const group = page.getByRole('group', { name: 'الحقل 1' });
    await group.getByLabel('مفتاح الحقل').fill('about');
    await group.getByLabel('نوع الحقل').selectOption('entry_ref');
    await group.getByLabel('التسمية بالعربية').fill('عن الفرع');
    await page.getByRole('button', { name: 'احفظ النوع' }).click();
    await page.getByText('اختر النوع الذي يشير إليه حقل الإدخال').waitFor();
    const target = group.getByLabel('نوع الإدخالات التي يشير إليها');
    expect(await target.locator('option').allTextContents()).toEqual(expect.arrayContaining(['اختر نوعًا', 'فرع', 'فارغ', 'review']));
    await target.selectOption('branch');
    await page.getByRole('button', { name: 'احفظ النوع' }).click();
    await page.waitForURL(/\/content\/review$/u);
    const saved = await call('GET', '/content/types/review', z.object({ fields: z.array(z.object({ key: z.string(), refType: z.string().optional() })) }));
    expect(saved.fields).toEqual([expect.objectContaining({ key: 'about', refType: 'branch' })]);
  });

  it('draws the entry form with that type\'s entries to choose from, and saves the id of the one chosen', async () => {
    await page.getByRole('link', { name: 'إدخال جديد' }).click();
    const form = page.getByRole('form', { name: 'إدخال جديد: تقييم' });
    await form.waitFor();
    const picker = form.getByLabel('عن الفرع');
    expect(await picker.evaluate((el) => el.tagName)).toBe('SELECT');
    expect(await form.locator('[data-field="about"] input').count()).toBe(0);
    expect(await picker.locator('option').allTextContents()).toEqual(['بلا اختيار', 'جدة', 'الرياض', 'الدمام']);
    await picker.selectOption({ label: 'الرياض' });
    await page.screenshot({ path: `${SHOTS}entry-picker.ar.png`, fullPage: true });
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await page.waitForURL(/\/content\/review$/u);
    const entries = await call('GET', '/content/types/review/entries', EntryPage);
    expect(entries.items[0]?.values).toEqual({ about: branchId[1] });
  });

  it('opens the entry again with the choice in place, and in English', async () => {
    await page.getByRole('row').nth(1).getByRole('link').click();
    const form = page.getByRole('form', { name: 'تعديل إدخال: تقييم' });
    await form.waitFor();
    expect(await form.getByLabel('عن الفرع').inputValue()).toBe(branchId[1]);
    await openPanel('content/review/entries/new', 'en');
    const english = page.getByRole('form', { name: /New entry/u });
    await english.waitFor();
    expect(await english.locator('[data-field="about"] select option').allTextContents()).toEqual(['Nothing chosen', 'جدة', 'الرياض', 'الدمام']);
    await noHorizontalScroll();
  });

  it('says when the type a field points at is gone, instead of offering a box', async () => {
    await call('PUT', '/content/types/review', z.unknown(), { nameAr: 'تقييم', nameEn: '', fields: [{ key: 'about', type: 'entry_ref', refType: 'vanished', labelAr: 'عن الفرع', labelEn: '' }] });
    await openPanel('content/review/entries/new');
    await page.getByText('النوع «vanished» الذي يشير إليه هذا الحقل غير موجود').waitFor();
    expect(await page.locator('[data-field="about"] input').count()).toBe(0);
  });
});

describe('the whole run', () => {
  it('logged no console error, no page error and no policy violation, and no request failed that was not meant', async () => {
    const reported: unknown = await page.evaluate(() => Reflect.get(window, '__violations'));
    expect(reported ?? []).toEqual([]);
    expect(problems.filter((p) => !/status of 40[04]/u.test(p))).toEqual([]);
    // Only the page for the missing target type may have answered with a refusal: a type that is gone is a 404.
    expect(refused.filter((line) => !/^404 GET \/v1\/stores\/[^/]+\/content\/types\/vanished/u.test(line))).toEqual([]);
  });
});
