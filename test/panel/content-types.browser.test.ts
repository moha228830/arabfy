// Custom content end to end in a real browser, beyond the first type of panel.browser.test.ts: every field type
// (text, rich text, number, money, boolean, date, image, url, product, collection, entry reference, list),
// editing the type, and deleting an entry and a type through the confirmation.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EntryPage } from '../../apps/panel/src/api/schemas.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

let rig: PanelRig;
let browser: Browser;
let page: Page;
let storeId = '';
const problems: string[] = [];

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function api<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const text = await page.evaluate(async (url) => (await fetch(url, { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).text(), `/v1/stores/${storeId}${path}`);
  return schema.parse(JSON.parse(text));
}
async function open(area: string): Promise<void> {
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/${area}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const FIELDS: readonly (readonly [string, string])[] = [
  ['title', 'text'], ['body', 'rich_text'], ['count', 'number'], ['cost', 'money'], ['flag', 'boolean'],
  ['day', 'date'], ['pic', 'image'], ['site', 'url'], ['prod', 'product_ref'], ['coll', 'collection_ref'], ['tags', 'list'],
];

describe('custom content types, all field types', () => {
  it('signs up and opens the panel', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'content@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.fill('#hero-input', 'متجر المحتوى');
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: 'متجر المحتوى' }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toHaveLength(36);
  });

  it('defines a type holding every field type, with a self reference', async () => {
    await open('content/_new');
    await page.getByLabel('المعرّف').fill('post');
    await page.getByLabel('اسم النوع بالعربية').fill('مقال');
    await page.getByLabel('اسم النوع بالإنجليزية').fill('Post');
    const all = [...FIELDS, ['related', 'entry_ref']] as const;
    for (const [index, [key, type]] of all.entries()) {
      await page.getByRole('button', { name: 'أضف حقلًا' }).click();
      const group = page.getByRole('group', { name: `الحقل ${String(index + 1)}` });
      await group.getByLabel('مفتاح الحقل').fill(key);
      await group.getByLabel('نوع الحقل').selectOption(type);
      await group.getByLabel('التسمية بالعربية').fill(`حقل ${key === 'title' ? 'العنوان' : String(index)}`);
      await group.getByLabel('التسمية بالإنجليزية').fill(`F ${key}`);
      if (key === 'title') await group.getByLabel('مطلوب').check();
    }
    await page.getByRole('group', { name: 'الحقل 12' }).getByLabel('نوع الإدخالات التي يشير إليها').selectOption('post');
    await page.getByRole('button', { name: 'احفظ النوع' }).click();
    await page.waitForURL(/\/content\/post$/u);
    await page.getByText('لا إدخالات بعد').waitFor();
  });

  it('draws a control for each field and saves a filled entry', async () => {
    await open('content/post/entries/new');
    const form = page.getByRole('form', { name: 'إدخال جديد: مقال' });
    await form.waitFor();
    for (const [key] of FIELDS) expect(await form.locator(`[data-field="${key}"]`).count(), key).toBe(1);
    expect(await form.locator('[data-field="related"]').count()).toBe(1);
    await form.getByRole('group', { name: 'حقل العنوان' }).getByLabel('بالعربية').fill('أول مقال');
    await form.locator('[data-field="count"] input').fill('7');
    await form.locator('[data-field="cost"] input').fill('45.50');
    await form.locator('[data-field="flag"] input').check();
    await form.locator('[data-field="day"] input').fill('2026-12-01');
    await form.locator('[data-field="site"] input').fill('https://example.com/a');
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await page.waitForURL(/\/content\/post$/u);
    const entries = await api('/content/types/post/entries', EntryPage);
    expect(entries.items).toHaveLength(1);
    expect(entries.items[0]?.values).toMatchObject({ title: { ar: 'أول مقال' }, count: 7, flag: true, day: '2026-12-01', site: 'https://example.com/a' });
  });

  it('adds a list item, saves, and the entry comes back with it', async () => {
    await page.getByRole('link', { name: /أول مقال/u }).click();
    const form = page.getByRole('form', { name: 'تعديل إدخال: مقال' });
    await form.waitFor();
    await form.locator('[data-field="tags"]').getByRole('button').first().click();
    await form.locator('[data-field="tags"] input').first().fill('وسم');
    await form.getByRole('button', { name: 'احفظ الإدخال' }).click();
    await page.waitForURL(/\/content\/post$/u);
    const entries = await api('/content/types/post/entries', EntryPage);
    expect(entries.items[0]?.values.tags).toEqual([{ ar: 'وسم', en: '' }]);
  });

  it('edits the type: hides a field and the form drops it', async () => {
    await open('content/post/edit');
    await page.getByRole('group', { name: 'الحقل 2' }).getByLabel('مخفي من النموذج').check();
    await page.getByRole('button', { name: 'احفظ النوع' }).click();
    await page.waitForURL(/\/content\/post$/u);
    await open('content/post/entries/new');
    await page.getByRole('form', { name: 'إدخال جديد: مقال' }).waitFor();
    expect(await page.locator('[data-field="body"]').count()).toBe(0);
  });

  it('deletes the entry, then the type', async () => {
    await open('content/post');
    await page.getByRole('link', { name: /أول مقال/u }).click();
    await page.getByRole('button', { name: 'احذف الإدخال' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await page.waitForURL(/\/content\/post$/u);
    await page.getByText('لا إدخالات بعد').waitFor();
    await open('content/post/edit');
    await page.getByRole('button', { name: 'احذف النوع' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تابع' }).click();
    await page.waitForURL(/\/content$/u);
    await page.getByText('لا أنواع محتوى بعد').waitFor();
    expect(problems).toEqual([]);
  });
});
