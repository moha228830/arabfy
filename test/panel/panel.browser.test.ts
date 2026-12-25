// The store panel in real Chromium (spec 13.4, m4; PLT-5, PLT-7, CNT-1 and CAT-1 from the merchant's
// side). A merchant registers through the page, makes a store, and opens /panel/: the same session,
// the same look. Then the m4 screens do their work against a real server and database (rig.ts).
// Run in the `browser` service. Every step is also the check that nothing logged an error or broke
// the content security policy, and the screens are photographed in both languages under __shots__/.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Collection, EntryPage, MediaPage, Product, ProductPage, StockView as StockViewShape, StoreSummary } from '../../apps/panel/src/api/schemas.ts';
import { picture } from '../media/real.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const EMAIL = 'panel@example.com';
const PASSWORD = 'correct horse battery';
const STORE = 'متجر العطور';
/** What the merchant typed, in Arabic only: it is shown as typed in the English panel, so it is not the panel's own text. */
const MERCHANT_TEXT = [STORE, 'الأكثر مبيعًا', 'قميص قطني', 'فرع', 'جدة'];

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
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

/** What the page's own storage holds: the panel must find the same session without signing in. */
const token = (): Promise<string> => page.evaluate(() => localStorage.getItem('nobel.session') ?? '');

/** A call to /v1 as the merchant, to check from the outside what the screens did. */
/** One GET of /v1 as the signed-in page does it, read through the panel's own schema so nothing is trusted unchecked. */
async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const text = await page.evaluate(async (url) => {
    const reply = await fetch(url, { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } });
    return reply.text();
  }, path.startsWith('/v1/') ? path : `/v1/stores/${storeId}${path}`);
  return schema.parse(JSON.parse(text));
}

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

describe('the way in', () => {
  it('registers through the page and makes a store', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', EMAIL);
    await page.fill('#password', PASSWORD);
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', STORE);
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    expect(await token()).toMatch(/^.{20,}$/u);
  });

  it('opens /panel/ with that session and lists the store, with no sign-in of its own', async () => {
    await page.goto(`${rig.origin}/panel/`);
    await page.waitForSelector('main h1');
    expect(await page.textContent('main h1')).toBe('متاجري');
    expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['ar', 'rtl']);
    const link = page.getByRole('link', { name: STORE });
    expect(await link.count()).toBe(1);
    await link.click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(await page.textContent('main h1')).toContain(STORE);
  });

  it('draws with the page’s own tokens and fonts', async () => {
    const look = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const body = getComputedStyle(document.body);
      return { accent: root.getPropertyValue('--accent').trim(), ground: root.getPropertyValue('--ground').trim(), font: body.fontFamily, background: body.backgroundColor, fontsLoaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family) };
    });
    expect(look.accent).toBe('#d90217');
    expect(look.ground).toBe('#f5f5f5');
    expect(look.font).toContain('Estedad');
    expect(look.background).toBe('rgb(245, 245, 245)');
    expect(look.fontsLoaded).toContain('Estedad');
  });
});

describe('the product, with its sizes, colours and stock (CAT-1, PLT-7)', () => {
  it('shows an empty list with a way to begin', async () => {
    await openPanel('products');
    expect(await page.textContent('main h1')).toBe('المنتجات');
    await page.getByText('لا منتجات بعد').waitFor();
    await page.screenshot({ path: `${SHOTS}products-empty.ar.png` });
  });

  it('refuses a product with no title, in the form, before it asks the server', async () => {
    await page.getByRole('link', { name: 'منتج جديد' }).click();
    await page.waitForSelector('form[aria-label="بيانات المنتج"]');
    await page.getByRole('button', { name: 'أنشئ المنتج' }).click();
    const alert = page.getByRole('alert').first();
    await alert.waitFor();
    expect(await alert.textContent()).toContain('عنوان');
    expect(await page.getByLabel('العنوان بالعربية').getAttribute('aria-invalid')).toBe('true');
  });

  it('creates it, gives it two options of two values, and generates four variants', async () => {
    await page.getByLabel('العنوان بالعربية').fill('قميص قطني');
    await page.getByLabel('العنوان بالإنجليزية').fill('Cotton shirt');
    await page.getByLabel('رابط المنتج').fill('cotton-shirt');
    await page.getByRole('button', { name: 'أنشئ المنتج' }).click();
    await page.waitForURL(/#\/stores\/[^/]+\/products\/[^/]+$/u);
    await page.getByRole('heading', { name: 'الخيارات' }).waitFor();

    await page.getByRole('button', { name: 'أضف خيارًا' }).click();
    await page.getByRole('button', { name: 'أضف خيارًا' }).click();
    const sizes = page.getByRole('group', { name: 'الخيار 1' });
    await sizes.getByLabel('اسم الخيار بالعربية').fill('المقاس');
    await sizes.getByLabel('اسم الخيار بالإنجليزية').fill('Size');
    const colours = page.getByRole('group', { name: 'الخيار 2' });
    await colours.getByLabel('اسم الخيار بالعربية').fill('اللون');
    await colours.getByLabel('اسم الخيار بالإنجليزية').fill('Colour');
    for (const [group, values] of [[sizes, [['صغير', 'S'], ['كبير', 'L']]], [colours, [['أحمر', 'Red'], ['أزرق', 'Blue']]]] as const) {
      for (const [index, [ar, en]] of values.entries()) {
        if (index > 0) await group.getByRole('button', { name: 'أضف قيمة' }).click();
        const value = group.getByRole('group', { name: `القيمة ${String(index + 1)}` });
        await value.getByLabel('بالعربية').fill(ar);
        await value.getByLabel('بالإنجليزية').fill(en);
      }
    }
    await page.getByRole('button', { name: 'احفظ الخيارات' }).click();
    await page.getByText('حُفظت الخيارات').waitFor();

    await page.getByLabel('السعر الأساسي').fill('149.99');
    await page.getByRole('button', { name: 'أنشئ المتغيرات' }).click();
    await page.getByRole('table', { name: 'المتغيرات' }).waitFor();
    expect(await page.getByRole('table', { name: 'المتغيرات' }).locator('tbody tr').count()).toBe(4);
  });

  it('sets the stock of each variant at the default location, and publishes', async () => {
    await page.getByRole('table', { name: 'المخزون' }).locator('tbody tr').nth(3).waitFor();
    for (const [index, row] of (await page.getByRole('table', { name: 'المخزون' }).locator('tbody tr').all()).entries()) {
      await row.getByRole('spinbutton').or(row.locator('input')).first().fill(String(10 + index));
    }
    await page.getByRole('button', { name: 'احفظ المخزون' }).click();
    await page.getByText('حُفظ المخزون').waitFor();
    await page.getByRole('button', { name: 'انشر المنتج' }).click();
    await page.getByText('منشور', { exact: true }).first().waitFor();
    await page.screenshot({ path: `${SHOTS}product.ar.png`, fullPage: true });

    const list = (await api('/catalog/products', ProductPage)).items;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ status: 'active', variantCount: 4 });
    const product = await api(`/catalog/products/${list[0]?.id ?? ''}`, Product);
    expect(product.variants.map((v) => v.priceMinor)).toEqual(['14999', '14999', '14999', '14999']);
    expect(product.variants.map((v) => v.optionValuesEn.join('/')).toSorted()).toEqual(['L/Blue', 'L/Red', 'S/Blue', 'S/Red']);
    expect(product.variants.map((v) => v.stock).toSorted((a, b) => (a ?? 0) - (b ?? 0))).toEqual([10, 11, 12, 13]);
  });

  it('does not undo a sale made while the stock page was open, and asks again with the new numbers (CAT-10)', async () => {
    const [summary] = (await api('/catalog/products', ProductPage)).items;
    const product = await api(`/catalog/products/${summary?.id ?? ''}`, Product);
    const first = product.variants[0];
    if (first === undefined) throw new Error('no variant');
    await openPanel(`products/${product.id}`);
    const box = page.getByRole('table', { name: 'المخزون' }).locator('tbody tr').first().locator('input');
    await box.waitFor();
    const opened = Number(await box.inputValue());
    // Someone else takes one unit while this page is open.
    await page.evaluate(async ([url, version, delta]) => {
      await fetch(url ?? '', { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' }, body: JSON.stringify({ delta, expectedVersion: version }) });
    }, [`/v1/stores/${storeId}/inventory/variants/${first.id}/levels/adjust`, (await api(`/inventory/variants/${first.id}`, StockViewShape)).levels[0]?.version ?? 0, -1] as const);

    await box.fill(String(opened + 5));
    await page.getByRole('button', { name: 'احفظ المخزون' }).click();
    await page.getByText('تغيّر المخزون منذ فتحت الصفحة').waitFor();
    await expect.poll(() => box.inputValue()).toBe(String(opened - 1));
    expect(refused.filter((line) => line.startsWith('409 POST /v1/stores/'))).toHaveLength(1);
    refused.length = 0;
    expect((await api(`/inventory/variants/${first.id}`, StockViewShape)).total).toBe(opened - 1);

    await box.fill(String(opened + 5));
    await page.getByRole('button', { name: 'احفظ المخزون' }).click();
    await page.getByText('حُفظ المخزون').waitFor();
    expect((await api(`/inventory/variants/${first.id}`, StockViewShape)).total).toBe(opened + 5);
  });

  it('lists the product, published, with its four variants', async () => {
    await openPanel('products');
    const row = page.getByRole('row', { name: /قميص قطني/u });
    await row.waitFor();
    expect(await row.textContent()).toContain('منشور');
    expect(await row.textContent()).toContain('4');
    await page.screenshot({ path: `${SHOTS}products.ar.png` });
    await noHorizontalScroll();
  });
});

describe('collections', () => {
  it('makes a collection and puts the product in it', async () => {
    await openPanel('collections');
    await page.getByText('لا تصنيفات بعد').waitFor();
    await page.getByLabel('اسم التصنيف بالعربية').fill('الأكثر مبيعًا');
    await page.getByRole('button', { name: 'أنشئ التصنيف' }).click();
    await page.getByRole('heading', { name: 'الأكثر مبيعًا' }).waitFor();
    await page.getByRole('checkbox', { name: 'قميص قطني' }).check();
    await page.getByRole('button', { name: 'احفظ منتجات التصنيف' }).click();
    await page.getByText('حُفظت منتجات التصنيف').waitFor();
    const collections = await api('/catalog/collections', z.array(Collection));
    expect(collections[0]?.productIds).toHaveLength(1);
    await page.screenshot({ path: `${SHOTS}collections.ar.png` });
  });
});

describe('custom content: the type «فرع» and its entry through the generated form (CNT-1)', () => {
  it('defines the type with its fields', async () => {
    await openPanel('content');
    await page.getByText('لا أنواع محتوى بعد').waitFor();
    await page.getByRole('link', { name: 'نوع جديد' }).click();
    await page.getByLabel('المعرّف').fill('branch');
    await page.getByLabel('اسم النوع بالعربية').fill('فرع');
    await page.getByLabel('اسم النوع بالإنجليزية').fill('Branch');
    const fields: readonly (readonly [string, string, string, string, boolean])[] = [
      ['city', 'text', 'المدينة', 'City', true],
      ['rooms', 'number', 'عدد الغرف', 'Rooms', false],
      ['open', 'boolean', 'مفتوح الآن', 'Open now', false],
    ];
    for (const [index, [key, type, ar, en, required]] of fields.entries()) {
      await page.getByRole('button', { name: 'أضف حقلًا' }).click();
      const group = page.getByRole('group', { name: `الحقل ${String(index + 1)}` });
      await group.getByLabel('مفتاح الحقل').fill(key);
      await group.getByLabel('نوع الحقل').selectOption(type);
      await group.getByLabel('التسمية بالعربية').fill(ar);
      await group.getByLabel('التسمية بالإنجليزية').fill(en);
      if (required) await group.getByLabel('مطلوب').check();
    }
    await page.getByRole('button', { name: 'احفظ النوع' }).click();
    await page.waitForURL(/\/content\/branch$/u);
    await page.getByText('لا إدخالات بعد').waitFor();
    await page.screenshot({ path: `${SHOTS}entries-empty.ar.png` });
  });

  it('draws the form of the type from what the API describes, and refuses a missing required field', async () => {
    await page.getByRole('link', { name: 'إدخال جديد' }).click();
    const form = page.getByRole('form', { name: 'إدخال جديد: فرع' });
    await form.waitFor();
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await form.getByRole('alert').first().waitFor();
    expect(await form.getByRole('group', { name: 'المدينة' }).getByLabel('بالعربية').getAttribute('aria-invalid')).toBe('true');
    await page.screenshot({ path: `${SHOTS}entry-form.ar.png`, fullPage: true });
  });

  it('saves the entry and lists it', async () => {
    const form = page.getByRole('form', { name: 'إدخال جديد: فرع' });
    await form.getByRole('group', { name: 'المدينة' }).getByLabel('بالعربية').fill('جدة');
    await form.getByLabel('عدد الغرف').fill('٣');
    await form.getByLabel('مفتوح الآن').check();
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await page.waitForURL(/\/content\/branch$/u);
    await page.getByRole('row', { name: /جدة/u }).waitFor();
    const entries = await api('/content/types/branch/entries', EntryPage);
    expect(entries.items).toHaveLength(1);
    expect(entries.items[0]?.values).toMatchObject({ city: { ar: 'جدة' }, rooms: 3, open: true });
    await page.screenshot({ path: `${SHOTS}entries.ar.png` });
  });

  it('opens the entry again with its values in the form, and changes it', async () => {
    await page.getByRole('link', { name: /جدة/u }).click();
    const form = page.getByRole('form', { name: 'تعديل إدخال: فرع' });
    await form.waitFor();
    expect(await form.getByLabel('عدد الغرف').inputValue()).toBe('3');
    await form.getByLabel('عدد الغرف').fill('5');
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await page.waitForURL(/\/content\/branch$/u);
    const entries = await api('/content/types/branch/entries', EntryPage);
    expect(entries.items[0]?.values).toMatchObject({ rooms: 5 });
  });

  it('lists the type', async () => {
    await openPanel('content');
    await page.getByRole('row', { name: /فرع/u }).waitFor();
    await page.screenshot({ path: `${SHOTS}content.ar.png` });
  });
});

describe('form submissions', () => {
  it('shows an empty state, then the message a visitor sent, and removes it', async () => {
    await openPanel('submissions');
    await page.getByText('لا رسائل بعد').waitFor();
    await page.screenshot({ path: `${SHOTS}submissions-empty.ar.png` });
    const subdomain = (await api('/v1/stores', z.array(StoreSummary)))[0]?.subdomain ?? '';
    await rig.forms.submit({ subdomain, kind: 'contact', ip: '203.0.113.7', fields: { name: 'سارة', email: 'sara@example.com', message: 'هل يتوفر مقاس كبير؟' } });
    await page.reload();
    await page.getByRole('row', { name: /سارة/u }).waitFor();
    await page.screenshot({ path: `${SHOTS}submissions.ar.png` });
    await page.getByRole('button', { name: 'احذف الرسالة' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await page.getByText('لا رسائل بعد').waitFor();
  });
});

describe('the media library', () => {
  it('uploads a picture, shows it from the media host, and removes it', async () => {
    await openPanel('media');
    await page.getByText('لا ملفات بعد').waitFor();
    await page.screenshot({ path: `${SHOTS}media-empty.ar.png` });
    await page.getByLabel('ارفع صورة').setInputFiles({ name: 'صورة.png', mimeType: 'image/png', buffer: Buffer.from(await picture('png', 16, 12)) });
    const image = page.locator('main img').first();
    await image.waitFor();
    expect(await image.getAttribute('src')).toContain(rig.mediaOrigin);
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(16);
    await page.screenshot({ path: `${SHOTS}media.ar.png` });
    const library = await api('/media', MediaPage);
    expect(library.items).toHaveLength(1);
    await page.getByRole('button', { name: 'احذف الملف' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await page.getByText('لا ملفات بعد').waitFor();
  });

  it('says what is wrong with a file the server refuses', async () => {
    await page.getByLabel('ارفع صورة').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    const alert = page.getByRole('alert').first();
    await alert.waitFor();
    expect((await alert.textContent())?.trim().length).toBeGreaterThan(5);
    expect(refused.some((line) => line.startsWith('400 POST /v1/stores/'))).toBe(true);
    refused.length = 0;
  });
});

describe('the staff screen', () => {
  it('invites by e-mail with the chosen permissions, lists the open invitation, and revokes it', async () => {
    await openPanel('staff');
    expect(await page.textContent('main h1')).toBe('الموظفون');
    await page.getByText('أعضاء الفريق').first().waitFor();
    await page.getByLabel('البريد الإلكتروني للموظف').fill('helper@example.com');
    await page.getByRole('checkbox', { name: 'الطلبات والزبائن' }).check();
    await page.getByRole('button', { name: 'أرسل الدعوة' }).click();
    await page.getByText('رابط الدعوة').first().waitFor();
    await page.getByRole('button', { name: 'إغلاق' }).click();
    const invites = page.locator('table', { has: page.getByText('helper@example.com') });
    await invites.getByText('الطلبات والزبائن').waitFor();
    await invites.getByRole('button', { name: 'إلغاء الدعوة' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await page.getByText('helper@example.com').waitFor({ state: 'detached' });
  });

  it('say so for an address that is not a screen', async () => {
    await page.goto(`${rig.origin}/panel/#/nowhere`);
    await page.getByRole('heading', { name: 'الصفحة غير موجودة' }).waitFor();
  });
});

describe('without a session', () => {
  it('asks the merchant to sign in on the page, and does not draw the screens', async () => {
    const anonymous = await browser.newContext({ locale: 'ar' });
    const bare = await anonymous.newPage();
    await bare.goto(`${rig.origin}/panel/`);
    await bare.getByRole('heading', { name: 'سجّل الدخول أولًا' }).waitFor();
    expect(await bare.getByRole('link', { name: 'إلى صفحة الدخول' }).getAttribute('href')).toBe('/');
    await anonymous.close();
  });
});

describe('in English', () => {
  it('reads left to right with no Arabic in the chrome, on every screen', async () => {
    for (const [area, title] of [['products', 'Products'], ['collections', 'Collections'], ['content', 'Content'], ['content/branch', 'Branch'], ['submissions', 'Form messages'], ['media', 'Media']] as const) {
      await openPanel(area, 'en');
      expect(await page.evaluate(() => [document.documentElement.lang, document.documentElement.dir])).toEqual(['en', 'ltr']);
      expect(await page.textContent('main h1')).toContain(title);
      const chrome = await page.evaluate(() =>
        [...document.querySelectorAll('nav, header, main h1, main h2, main button, main label, main th')]
          .map((n) => {
            // The language switch names the other language in its own script, on purpose (UI-1), and a mark can be hidden.
            const copy = n.cloneNode(true);
            if (!(copy instanceof Element)) return '';
            for (const skip of copy.querySelectorAll('[data-language-name], [aria-hidden="true"]')) skip.remove();
            return copy.matches('[data-language-name]') ? '' : (copy.textContent ?? '');
          })
          .join(' '),
      );
      expect(MERCHANT_TEXT.reduce((text, mine) => text.replaceAll(mine, ''), chrome), area).not.toMatch(/\p{Script=Arabic}/u);
      await noHorizontalScroll();
      await page.screenshot({ path: `${SHOTS}${area.replace('/', '-')}.en.png` });
    }
  });

  it('draws the entry form in English, with the English labels the API sent', async () => {
    await openPanel('content/branch/entries/new', 'en');
    const form = page.getByRole('form', { name: 'New entry: Branch' });
    await form.waitFor();
    await form.getByRole('group', { name: 'City' }).waitFor();
    await form.getByLabel('Rooms').waitFor();
    await page.screenshot({ path: `${SHOTS}entry-form.en.png`, fullPage: true });
  });

  it('draws the product screen in English', async () => {
    const list = (await api('/catalog/products', ProductPage)).items;
    await openPanel(`products/${list[0]?.id ?? ''}`, 'en');
    await page.getByRole('heading', { name: 'Options' }).waitFor();
    await page.screenshot({ path: `${SHOTS}product.en.png`, fullPage: true });
  });
});

describe('on a phone', () => {
  it('fits 360 pixels on every screen, with no sideways scroll', async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    const list = (await api('/catalog/products', ProductPage)).items;
    for (const area of ['products', `products/${list[0]?.id ?? ''}`, 'collections', 'content', 'content/branch', 'content/branch/entries/new', 'submissions', 'media']) {
      await openPanel(area);
      await noHorizontalScroll();
    }
    await openPanel('products');
    await page.screenshot({ path: `${SHOTS}products.ar.360.png` });
    await page.setViewportSize({ width: 1280, height: 900 });
  });
});

describe('the whole run', () => {
  it('logged no console error, no page error and no policy violation, and no request failed that the test did not mean', async () => {
    const reported: unknown = await page.evaluate(() => Reflect.get(window, '__violations'));
    expect(reported ?? []).toEqual([]);
    expect(problems.filter((p) => !/status of (400|409)/u.test(p))).toEqual([]);
    expect(refused).toEqual([]);
  });
});
