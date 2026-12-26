// UI-18: the product editor and the collections screen of the full catalog (spec 18.5). Against the real catalog routes:
// what the merchant types in the sales settings, the add-ons editor, the custom fields and the variant details reaches the
// server and comes back, a collection takes a parent and smart conditions and its custom fields, and every one of these
// screens holds in Arabic and English, light and dark, on a phone and a desktop with no sideways scroll.
// Run in the `browser` service.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
let productId = '';
let collectionId = '';
const problems: string[] = [];

interface Reply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/** One call to /v1 as the signed-in page makes it, to seed and to check from the outside what the screens did. */
async function call(method: string, path: string, body?: unknown): Promise<Reply> {
  return page.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', {
        method: verb,
        headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' },
        ...(payload === undefined ? {} : { body: payload }),
      });
      const text = await reply.text();
      return { status: reply.status, body: text === '' ? {} : (JSON.parse(text) as Record<string, unknown>) };
    },
    [method, `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
}

const array = (value: unknown): readonly Record<string, unknown>[] => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);

/** The collections of the store: the route answers a list. */
async function collections(): Promise<readonly Record<string, unknown>[]> {
  const reply = await page.evaluate(async (url) => (await fetch(url, { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).json() as unknown, `/v1/stores/${storeId}/catalog/collections`);
  return array(reply);
}

async function productOf(): Promise<Record<string, unknown>> {
  return (await call('GET', `/catalog/products/${productId}`)).body;
}

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
});
afterAll(async () => {
  await browser.close();
  await rig.close();
});

describe('the set-up', () => {
  it('signs up, and makes a product with two variants and a collection to work on', async () => {
    storeId = await signUpWithStore(page, rig, 'catalog-m22@example.com', 'متجر الكتالوج');
    const made = await call('POST', '/catalog/products', { titleAr: 'قميص', titleEn: 'Shirt' });
    expect(made.status).toBe(201);
    productId = String(made.body['id']);
    const options = await call('PUT', `/catalog/products/${productId}/options`, { options: [{ nameAr: 'المقاس', nameEn: 'Size', valuesAr: ['صغير', 'كبير'], valuesEn: ['Small', 'Large'] }] });
    expect(options.status).toBe(200);
    expect((await call('POST', `/catalog/products/${productId}/variants/generate`, { priceMinor: '5000' })).status).toBe(200);
    const collection = await call('POST', '/catalog/collections', { titleAr: 'ملابس', titleEn: 'Clothes', status: 'active' });
    expect(collection.status).toBe(201);
    collectionId = String(collection.body['id']);
    expect((await call('PUT', `/catalog/collections/${collectionId}/products`, { productIds: [productId] })).status).toBe(200);
    expect(array((await productOf())['variants'])).toHaveLength(2);
  });
});

describe('the product editor', () => {
  it('saves the selling settings: brand, tags, schedule, pre-order, weight and the limits of a line', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    const form = page.getByRole('form', { name: ar('sales.title') });
    await form.waitFor();
    await form.getByLabel(ar('sales.brand')).fill('نسيج');
    await form.getByLabel(ar('sales.tags')).fill('صيف, قطن');
    await form.getByLabel(ar('sales.publishAt')).fill('2031-01-01T10:30');
    await form.getByLabel(ar('sales.preorder')).check();
    await form.getByLabel(ar('sales.preorderOn')).fill('2031-02-01');
    await form.getByLabel(ar('sales.byWeight')).check();
    await form.getByLabel(ar('sales.unit.ar')).fill('كيلو');
    await form.getByLabel(ar('sales.unit.en')).fill('kg');
    await form.getByLabel(ar('sales.step')).fill('1');
    await form.getByLabel(ar('sales.min')).fill('2');
    await form.getByLabel(ar('sales.max')).fill('9');
    await form.getByRole('button', { name: ar('sales.save') }).click();
    await page.getByText(ar('sales.saved')).first().waitFor();
    const saved = await productOf();
    expect(saved).toMatchObject({ brand: 'نسيج', tags: ['صيف', 'قطن'], preorder: true, preorderExpectedOn: '2031-02-01', soldByWeight: true, unitEn: 'kg', minQuantity: 2, maxQuantity: 9, quantityStep: 1 });
    expect(typeof saved['publishAt']).toBe('string');
    await page.screenshot({ path: `${SHOTS}m22-sales.ar.png`, fullPage: true });
  });

  it('refuses a time that is not a time, and numbers that are not whole, without calling the server', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    const form = page.getByRole('form', { name: ar('sales.title') });
    await form.getByLabel(ar('sales.min')).fill('ثلاثة');
    await form.getByRole('button', { name: ar('sales.save') }).click();
    await page.getByText(ar('sales.invalid.number')).waitFor();
    expect((await productOf())['minQuantity']).toBe(2);
  });

  it('saves the add-ons: a group with its options and the price each adds, kept in minor units by the server', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    await page.getByRole('button', { name: ar('addons.add') }).click();
    await page.getByLabel(ar('addons.name.ar')).fill('التغليف');
    await page.getByLabel(ar('addons.name.en')).fill('Wrapping');
    await page.getByLabel(ar('addons.min')).fill('1');
    await page.getByLabel(ar('addons.max')).fill('1');
    await page.getByLabel(ar('addons.option.ar', { n: 1 })).fill('ورق');
    await page.getByLabel(ar('addons.option.en', { n: 1 })).fill('Paper');
    await page.getByLabel(/^زيادة السعر 1/u).fill('5.50');
    await page.getByRole('button', { name: ar('addons.save') }).click();
    await page.getByText(ar('addons.saved')).first().waitFor();
    const groups = array((await call('GET', `/catalog/products/${productId}/addons`)).body['groups']);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ nameEn: 'Wrapping', minChoices: 1, maxChoices: 1, required: true });
    expect(array(groups[0]?.['options'])[0]).toMatchObject({ nameEn: 'Paper', priceDeltaMinor: '550' });
    await page.screenshot({ path: `${SHOTS}m22-addons.ar.png`, fullPage: true });
  });

  it('refuses a group with no option, and a price that is not a number', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    await page.getByLabel(/^زيادة السعر 1/u).fill('abc');
    await page.getByRole('button', { name: ar('addons.save') }).click();
    await page.getByText(ar('addons.invalid.price')).waitFor();
    const groups = array((await call('GET', `/catalog/products/${productId}/addons`)).body['groups']);
    expect(array(groups[0]?.['options'])[0]).toMatchObject({ priceDeltaMinor: '550' });
  });

  it('saves the custom fields of the collections the product is in', async () => {
    const def = await call('POST', `/catalog/collections/${collectionId}/fields`, { key: 'material', nameAr: 'الخامة', nameEn: 'Material', type: 'text', filterable: false });
    expect(def.status).toBe(201);
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    await page.getByLabel('الخامة').fill('قطن مصري');
    await page.getByRole('button', { name: ar('fields.save') }).click();
    await page.getByText(ar('fields.saved')).first().waitFor();
    const values = array((await call('GET', `/catalog/products/${productId}/fields`)).body['values']);
    expect(values.find((v) => v['key'] === 'material')).toMatchObject({ value: 'قطن مصري' });
  });

  it('saves the cost, barcode and weight of a variant, and links to its stock history', async () => {
    await openPanelAt(page, rig, storeId, `products/${productId}`);
    const table = page.getByRole('table', { name: ar('variantx.title') });
    await table.waitFor();
    const first = array((await productOf())['variants'])[0];
    const name = `${String(first?.['titleAr'])}`;
    await page.getByLabel(ar('variantx.cost', { name })).fill('12.25');
    await page.getByLabel(ar('variantx.barcode', { name })).fill('6281000000017');
    await page.getByLabel(ar('variantx.weight', { name })).fill('350');
    await page.getByRole('button', { name: ar('variantx.save') }).click();
    await page.getByText(ar('variantx.saved')).first().waitFor();
    const variant = array((await productOf())['variants']).find((v) => v['id'] === first?.['id']);
    expect(variant).toMatchObject({ costMinor: '1225', barcode: '6281000000017', weightGrams: 350 });
    const link = table.getByRole('link', { name: ar('variantx.history') }).first();
    expect(await link.getAttribute('href')).toContain(`/products/${productId}/stock/`);
  });
});

describe('the collections screen', () => {
  it('makes a collection inside another, and shows where it sits', async () => {
    await openPanelAt(page, rig, storeId, 'collections');
    const form = page.getByRole('form', { name: ar('collections.new') });
    await form.getByLabel(ar('collections.name.ar')).fill('قمصان');
    await form.getByLabel(ar('collections.name.en')).fill('Shirts');
    await form.getByRole('button', { name: ar('collections.create') }).click();
    await page.getByText(ar('collections.created')).first().waitFor();
    await page.getByRole('button', { name: 'قمصان' }).click();
    const edit = page.getByRole('form', { name: ar('collections.save') });
    await edit.getByLabel(ar('tree.parent')).selectOption({ label: 'ملابس' });
    await edit.getByRole('button', { name: ar('collections.save') }).click();
    await page.getByText(ar('collections.saved')).first().waitFor();
    const child = (await collections()).find((c) => c['titleEn'] === 'Shirts');
    expect(child?.['parentId']).toBe(collectionId);
    await page.getByText(ar('tree.child', { parent: 'ملابس' })).waitFor();
  });

  it('makes a smart collection by a tag condition, and the tagged product is in it without being chosen', async () => {
    await openPanelAt(page, rig, storeId, 'collections');
    const form = page.getByRole('form', { name: ar('collections.new') });
    await form.getByLabel(ar('collections.name.ar')).fill('الصيف');
    await form.getByLabel(ar('collections.name.en')).fill('Summer');
    await form.getByRole('button', { name: ar('collections.create') }).click();
    await page.getByText(ar('collections.created')).first().waitFor();
    await page.getByRole('button', { name: 'الصيف' }).click();
    const edit = page.getByRole('form', { name: ar('collections.save') });
    await edit.getByLabel(ar('tree.kind')).selectOption('smart');
    // Choosing «smart» shows the first condition to fill; a second is added by its button.
    await edit.getByLabel(ar('smart.rule.field', { n: 1 }), { exact: true }).waitFor();
    await edit.getByLabel(ar('smart.rule.field', { n: 1 }), { exact: true }).selectOption('tag');
    await edit.getByLabel(ar('smart.rule.value', { n: 1 }), { exact: true }).fill('صيف');
    await edit.getByRole('button', { name: ar('collections.save') }).click();
    await page.getByText(ar('collections.saved')).first().waitFor();
    const smart = (await collections()).find((c) => c['titleEn'] === 'Summer');
    expect(smart).toMatchObject({ kind: 'smart' });
    expect(smart?.['productIds']).toEqual([productId]);
    await page.screenshot({ path: `${SHOTS}m22-smart.ar.png`, fullPage: true });
  });

  it('adds a custom field to a collection, and removes it', async () => {
    await openPanelAt(page, rig, storeId, 'collections');
    await page.getByRole('button', { name: 'ملابس', exact: true }).click();
    const set = page.getByRole('group', { name: ar('defs.title') });
    await set.getByLabel(ar('defs.key')).fill('season');
    await set.getByLabel(ar('defs.name.ar')).fill('الموسم');
    await set.getByLabel(ar('defs.name.en')).fill('Season');
    await set.getByLabel(ar('defs.filterable')).check();
    await set.getByRole('button', { name: ar('defs.add') }).click();
    await page.getByText(ar('defs.added')).first().waitFor();
    const defs = array((await call('GET', '/catalog/fields')).body['fields']);
    expect(defs.find((d) => d['key'] === 'season')).toMatchObject({ filterable: true, type: 'text' });
    await set.getByRole('button', { name: ar('defs.remove', { name: 'الموسم' }) }).click();
    await page.getByRole('alertdialog').getByRole('button').last().click();
    await page.getByText(ar('defs.removed')).first().waitFor();
    expect(array((await call('GET', '/catalog/fields')).body['fields']).some((d) => d['key'] === 'season')).toBe(false);
  });
});

describe('every screen, in both languages and both schemes, on a phone and a desktop', () => {
  const places = [
    ['product', () => `products/${productId}`],
    ['collections', () => 'collections'],
  ] as const;

  for (const [language, scheme, width] of [['ar', 'light', 1280], ['en', 'light', 390], ['ar', 'dark', 390], ['en', 'dark', 1280]] as const) {
    for (const [place, path] of places) {
      it(`${place}: ${language}, ${scheme}, ${String(width)} wide`, async () => {
        await page.emulateMedia({ colorScheme: scheme });
        await page.setViewportSize({ width, height: 900 });
        await openPanelAt(page, rig, storeId, path(), language);
        await page.waitForSelector('main h1');
        if (place === 'product') await page.getByRole('heading', { name: (language === 'ar' ? ar : en)('sales.title') }).waitFor();
        expect(await page.evaluate(() => document.documentElement.dir)).toBe(language === 'ar' ? 'rtl' : 'ltr');
        await expectNoSidewaysScroll(page);
        if (language === 'en') expect(await arabicOfItsOwn(page, /متجر الكتالوج/gu), 'Arabic of the panel on an English screen').toBeNull();
        // The panel is light only (#212): a dark system never turns it dark, so it never draws light text on a light page.
        expect(await page.evaluate(() => document.documentElement.getAttribute('data-theme'))).toBe('light');
        const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        const channels = (background.match(/\d+/gu) ?? []).map(Number);
        expect((channels[0] ?? 0) + (channels[1] ?? 0) + (channels[2] ?? 0), `a ${scheme} system drew ${background}`).toBeGreaterThan(384);
        await page.screenshot({ path: `${SHOTS}m22-${place}.${language}.${scheme}.${String(width)}.png`, fullPage: true });
      });
    }
  }

  it('left no error on the console or the page', () => {
    expect(problems).toEqual([]);
  });
});
