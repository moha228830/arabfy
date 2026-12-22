// The store customizer in real Chromium (spec 13.4, 11.4.1; EDT-12): reorder, hide, edit a text, upload a
// picture, save a draft that starts from the version it opened on, the preview that follows each save,
// publish and discard, the build lock and the moved draft, in Arabic and English and at phone width.
// The server's version rules are asked of the real use cases in test/themes/editor and test/themes/working-draft.test.ts;
// here the routes are answered by a small double (page.route) so each state of the screen can be set, and the
// requests the screen sends are kept and read. Run in the `browser` service.
import { z } from 'zod';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const w = (ar: string, en: string): { ar: string; en: string } => ({ ar, en });
const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAYAAAC09K7GAAAAFklEQVR4nGNgYGD4z8DAwMAEoRlgAAAXUAEDwGfyJAAAAABJRU5ErkJggg==', 'base64');

const hero = { id: 'hero', type: 'hero', name: w('البطل', 'Hero'), disabled: false, core: false, settings: { heading: 'Welcome' }, blocks: [] };
const faq = { id: 'faq', type: 'faq', name: w('الأسئلة', 'FAQ'), disabled: false, core: false, settings: {}, blocks: [{ id: 'q1', type: 'item', settings: { q: 'One?' } }] };
const about = { id: 'about', type: 'hero', name: w('البطل', 'Hero'), disabled: true, core: false, settings: {}, blocks: [] };
const main = { id: 'main', type: 'main-product', name: w('المنتج', 'Product'), disabled: false, core: true, settings: {}, blocks: [] };
const T = (label: string) => ({ ar: label, en: label });
const HERO_TYPE = {
  type: 'hero', name: w('البطل', 'Hero'), addable: true,
  settings: [
    { id: 'heading', type: 'text', label: w('العنوان', 'Heading') },
    { id: 'image', type: 'image_picker', label: w('الصورة', 'Image') },
    { id: 'tint', type: 'color', label: T('Tint'), default: '#ffffff' },
    { id: 'height', type: 'range', label: T('Height'), min: 10, max: 50, step: 5, default: 20 },
  ],
  blocks: [],
};
const FAQ_TYPE = { type: 'faq', name: w('الأسئلة', 'FAQ'), addable: true, maxBlocks: 3, settings: [{ id: 'title', type: 'text', label: T('Title') }], blocks: [{ type: 'item', name: w('سؤال', 'Question'), settings: [{ id: 'q', type: 'text', label: w('السؤال', 'Question') }] }] };

function editorBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    base: { versionId: V1, kind: 'published', publishedId: V1 },
    locked: false,
    canSave: true,
    view: {
      pages: [{ template: 'index', sections: [hero, faq, about] }, { template: 'product', sections: [main] }],
      fixed: [{ id: 'header', type: 'header', name: w('الرأس', 'Header'), disabled: false, core: false, settings: { tagline: 'Hi' }, blocks: [] }],
      sectionTypes: [HERO_TYPE, FAQ_TYPE, { type: 'header', name: w('الرأس', 'Header'), addable: false, settings: [{ id: 'tagline', type: 'text', label: T('Tagline') }], blocks: [] }],
      theme: { groups: [{ name: w('الألوان', 'Colors'), settings: [{ id: 'color_primary', type: 'color', label: w('الأساسي', 'Primary'), default: '#5b2a3c' }] }], values: { color_primary: '#111111' } },
    },
    ...over,
  };
}

const VERSION = z.object({ versionId: z.string() });
const SAVE = z.custom<Double['saves'][number]>();

interface Double {
  get: { status: number; body: unknown };
  saves: { base: string; edit: { pages?: { template: string; sections: { id: string; disabled?: boolean; settings: Record<string, unknown> }[] }[]; theme?: Record<string, unknown> } }[];
  save: { status: number; body: unknown };
  previews: string[];
  publishes: string[];
  discards: number;
  uploads: number;
}
const double: Double = { get: { status: 200, body: editorBody() }, saves: [], save: { status: 200, body: { versionId: V2, status: 'passed', problems: [] } }, previews: [], publishes: [], discards: 0, uploads: 0 };

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];

const json = (route: Route, status: number, body: unknown): Promise<void> => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  // Nothing is ignored but a refused request the double answers on purpose (400, 409, 503, or a 404 on a theme image it invents). A frame
  // or a picture the panel's own policy refuses is a console error and fails the run (task: the preview is allowed in).
  page.on('console', (message) => {
    if (message.type() === 'error' && !/status of [45]\d\d/u.test(message.text())) problems.push(`console: ${message.text()}`);
  });
  await page.route(/\/v1\/stores\/[^/]+\/theme-editor/u, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/theme-editor/u, '');
    const method = request.method();
    if (method === 'GET' && path === '') return json(route, double.get.status, double.get.body);
    if (method === 'POST' && path === '/preview') {
      const { versionId } = VERSION.parse(JSON.parse(request.postData() ?? '{}'));
      double.previews.push(versionId);
      return json(route, 200, { origin: rig.previewOrigin, expiresAt: '2030-01-01T00:00:00.000Z' });
    }
    if (method === 'PUT' && path === '/draft') {
      double.saves.push(SAVE.parse(JSON.parse(request.postData() ?? '{}')));
      return json(route, double.save.status, double.save.body);
    }
    if (method === 'POST' && path === '/uploads') {
      double.uploads += 1;
      return json(route, 201, { path: 'assets/hero-1a2b3c4d.png', name: 'hero-1a2b3c4d.png', width: 4, height: 3, bytes: PNG.length });
    }
    if (method === 'GET' && path === '/changes') {
      return json(route, 200, { versionId: V2, summary: { changed: false, sections: { added: [], removed: [], reordered: [], hidden: [], shown: [] }, settings: { count: 0, names: [] }, images: { added: [], changed: [], removed: [] } }, suggested: { products: [], pages: [] } });
    }
    if (method === 'POST' && path === '/publish') {
      double.publishes.push(VERSION.parse(JSON.parse(request.postData() ?? '{}')).versionId);
      return json(route, 200, { versionId: V2, approved: { products: 0, pages: 0, failed: 0 } });
    }
    if (method === 'DELETE' && path === '/draft') {
      double.discards += 1;
      return route.fulfill({ status: 204 });
    }
    return route.continue();
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

beforeEach(() => {
  double.get = { status: 200, body: editorBody() };
  double.saves = [];
  double.save = { status: 200, body: { versionId: V2, status: 'passed', problems: [] } };
  double.previews = [];
  double.publishes = [];
  double.discards = 0;
  double.uploads = 0;
});

async function open(language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/customize`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const sectionIds = (): Promise<string[]> => page.locator('.cz-sections [data-section]').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-section') ?? ''));

async function noHorizontalScroll(): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'the screen scrolls sideways').toBeLessThanOrEqual(client ?? 0);
}

describe('set-up', () => {
  it('registers a merchant and makes a store', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'customizer@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', 'متجر المخصّص');
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: 'متجر المخصّص' }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  });

  it('is reached from the navigation and from the general settings', async () => {
    await open();
    await page.getByRole('navigation', { name: 'أقسام المتجر' }).getByRole('link', { name: 'تخصيص المتجر' }).click();
    await page.waitForURL(/\/customize$/u);
    await page.goto(`${rig.origin}/panel/#/stores/${storeId}/general`);
    await page.reload();
    await page.getByRole('link', { name: 'خصّص شكل المتجر' }).click();
    await page.waitForURL(/\/customize$/u);
  });
});

describe('Arabic, on a desktop', () => {
  it('lists the sections of the home page in order, with the hidden one marked, and the preview of the opened version', async () => {
    await open();
    await page.waitForSelector('.cz-sections');
    expect(await sectionIds()).toEqual(['hero', 'faq', 'about']);
    expect(await page.locator('[data-section="about"]').textContent()).toContain('مخفي');
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    await expect.poll(() => [...new Set(double.previews)]).toEqual([V1]);
    expect(await page.locator('.cz-stage iframe').getAttribute('src')).toBe(`${rig.previewOrigin}/?lang=ar`);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}customize-list.ar.png`, fullPage: true });
  });

  it('loads the preview host in the frame under the panel policy, with no policy refusal', async () => {
    await open();
    await page.waitForSelector('.cz-stage iframe');
    const frame = page.frameLocator('.cz-stage iframe');
    await frame.locator('h1').waitFor();
    expect(await frame.locator('h1').textContent()).toBe('preview host');
    const policy = await page.evaluate(async () => (await fetch('/panel/')).headers.get('content-security-policy'));
    expect(policy).toContain(`frame-src ${new URL(rig.previewOrigin).protocol}//*.stores.localhost`);
    expect(problems.filter((line) => /Content Security Policy|Refused to/u.test(line))).toEqual([]);
  });

  it('reorders by the buttons, hides, and saves one draft that starts from the version it opened on', async () => {
    await open();
    await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().click();
    expect(await sectionIds()).toEqual(['faq', 'hero', 'about']);
    await page.getByRole('button', { name: 'أخفِ الأسئلة' }).click();
    expect(await page.locator('[data-section="faq"]').textContent()).toContain('مخفي');
    expect(await page.getByRole('status').filter({ hasText: 'تعديلات غير محفوظة' }).count()).toBe(1);
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    await expect.poll(() => double.saves.length).toBe(1);
    const sent = double.saves[0];
    expect(sent?.base).toBe(V1);
    expect(sent?.edit.pages?.map((p) => p.template)).toEqual(['index']);
    expect(sent?.edit.pages?.[0]?.sections.map((s) => [s.id, s.disabled ?? false])).toEqual([['faq', true], ['hero', false], ['about', true]]);
    // The preview follows the save: a new version, a new address.
    await expect.poll(() => [...new Set(double.previews)]).toEqual([V1, V2]);
    await page.getByText('لا تعديلات جديدة').waitFor();
    await page.getByText('حُفظت المسودة وظهرت في المعاينة').waitFor();
    expect(await page.locator('[data-base]').getAttribute('data-base')).toBe('working');
  });

  it('moves a section with the keyboard alone', async () => {
    await open();
    await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().focus();
    await page.keyboard.press('Enter');
    expect(await sectionIds()).toEqual(['faq', 'hero', 'about']);
  });

  it('removes and adds a section, never offers to remove the main content', async () => {
    await open();
    await page.getByRole('button', { name: 'احذف الأسئلة' }).click();
    expect(await sectionIds()).toEqual(['hero', 'about']);
    await page.getByRole('button', { name: /أضف قسمًا/u }).click();
    await page.getByRole('group', { name: 'اختر نوع القسم' }).getByRole('button', { name: 'الأسئلة' }).click();
    expect(await sectionIds()).toEqual(['hero', 'about', 'faq']);
    await page.locator('#cz-page').selectOption('product');
    expect(await sectionIds()).toEqual(['main']);
    expect(await page.getByRole('button', { name: /احذف|أخفِ/u }).count()).toBe(0);
    expect(await page.locator('[data-section="main"]').textContent()).toContain('محتوى الصفحة الأساسي');
  });

  it('edits a text setting and the design colour, and saves only what changed', async () => {
    await open();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.getByRole('group', { name: 'العنوان' }).getByLabel('العربية').fill('أهلًا بكم');
    await page.getByRole('button', { name: /رجوع/u }).click();
    await page.getByRole('button', { name: 'إعدادات التصميم' }).click();
    await page.getByRole('textbox', { name: 'الأساسي' }).last().fill('#abcdef');
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    await expect.poll(() => double.saves.length).toBe(1);
    const edit = double.saves[0]?.edit;
    expect(edit?.theme).toEqual({ color_primary: '#abcdef' });
    // The plain «Welcome» the section held reads the same in both languages; typing the Arabic one keeps it as the English one.
    expect(edit?.pages?.[0]?.sections[0]?.settings).toEqual({ heading: { ar: 'أهلًا بكم', en: 'Welcome' } });
  });

  it('uploads a picture, shows it, and saves it as an upload of the new version', async () => {
    await open();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.locator('.cz-image input[type="file"]').setInputFiles({ name: 'hero.png', mimeType: 'image/png', buffer: PNG });
    await page.getByText('صورة جديدة تُحفظ مع التعديلات').waitFor();
    expect(double.uploads).toBe(1);
    expect(await page.locator('.cz-thumb').getAttribute('src')).toMatch(/^blob:/u);
    await page.getByRole('button', { name: /رجوع/u }).click();
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    await expect.poll(() => double.saves.length).toBe(1);
    const image = double.saves[0]?.edit.pages?.[0]?.sections[0]?.settings['image'];
    expect(image).toMatchObject({ asset: 'assets/hero-1a2b3c4d.png', width: 4, height: 3 });
  });

  it('refuses a file that is not a picture or is too big before it is sent', async () => {
    await open();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.locator('.cz-image input[type="file"]').setInputFiles({ name: 'a.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    await page.getByText(/ارفع صورة بصيغة/u).waitFor();
    await page.locator('.cz-image input[type="file"]').setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: Buffer.alloc(2 * 1024 * 1024 + 1) });
    await page.getByText('حجم الصورة أكبر من 2 ميغابايت.').waitFor();
    expect(double.uploads).toBe(0);
  });

  it('puts a block in a section that has them, and stops at the most it holds', async () => {
    await open();
    await page.getByRole('button', { name: 'عدّل الأسئلة' }).click();
    await page.getByRole('button', { name: 'أضف سؤال' }).click();
    await page.getByRole('button', { name: 'أضف سؤال' }).click();
    expect(await page.locator('.cz-block').count()).toBe(3);
    expect(await page.getByRole('button', { name: 'أضف سؤال' }).isDisabled()).toBe(true);
    await page.getByText('وصلت إلى أقصى عدد من العناصر.').waitFor();
  });

  it('says in plain words when the gate refused, and keeps the changes', async () => {
    double.save = { status: 200, body: { versionId: V2, status: 'failed', problems: [{ code: 'b6.render', file: 'sections/hero.liquid', message: w('فشل عرض الصفحة الرئيسية', 'The home page failed to render') }] } };
    await open();
    await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().click();
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    const verdict = page.getByRole('alert').filter({ hasText: 'لم تجتز المسودة فحص الجودة' });
    await verdict.waitFor();
    expect(await verdict.textContent()).toContain('فشل عرض الصفحة الرئيسية');
    expect(await sectionIds()).toEqual(['faq', 'hero', 'about']);
    expect([...new Set(double.previews)]).toEqual([V1]);
  });

  it('shows a refused edit by field', async () => {
    double.save = { status: 400, body: { code: 'theme_editor.edit_invalid', message: 'الحقل غير مقبول', details: { problems: [{ code: 'value_invalid', path: 'pages.index.hero.heading' }] } } };
    await open();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.getByRole('group', { name: 'العنوان' }).getByLabel('العربية').fill('x');
    await page.getByRole('button', { name: /رجوع/u }).click();
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    await page.getByText('في التعديل ما لا يقبله التصميم').waitFor();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.getByText('هذه القيمة غير مقبولة').waitFor();
  });

  it('never overwrites a draft that moved: it says so and offers a reload', async () => {
    double.save = { status: 409, body: { code: 'theme.draft_moved', message: 'تغيّرت المسودة' } };
    await open();
    await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().click();
    await page.getByRole('button', { name: 'احفظ المسودة' }).click();
    await page.getByRole('alert').filter({ hasText: 'تغيّرت المسودة' }).waitFor();
    await page.getByRole('button', { name: 'حدّث الصفحة' }).waitFor();
    expect(await sectionIds()).toEqual(['faq', 'hero', 'about']);
  });

  it('is read-only with a banner while a build runs, and still previews', async () => {
    double.get = { status: 200, body: editorBody({ locked: true }) };
    await open();
    await page.getByText('يجري بناء في متجرك الآن').waitFor();
    expect(await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'احفظ المسودة' }).isDisabled()).toBe(true);
    await expect.poll(() => [...new Set(double.previews)]).toEqual([V1]);
  });

  it('explains when saving is not plugged in yet', async () => {
    double.get = { status: 200, body: editorBody({ canSave: false }) };
    await open();
    await page.getByText('الحفظ غير متاح الآن').waitFor();
    expect(await page.getByRole('button', { name: 'احفظ المسودة' }).isDisabled()).toBe(true);
  });

  it('has an empty state for a store with no design', async () => {
    double.get = { status: 404, body: { code: 'theme_editor.no_theme', message: 'x' } };
    await open();
    await page.getByText('لا تصميم لمتجرك بعد').waitFor();
    await noHorizontalScroll();
  });

  it('shows a failed load with a retry', async () => {
    double.get = { status: 503, body: { code: 'x', message: 'تعذّر' } };
    await open();
    await page.getByRole('button', { name: /أعد المحاولة|إعادة/u }).waitFor();
  });
});

describe('publishing and discarding a working draft', () => {
  beforeEach(() => {
    double.get = { status: 200, body: editorBody({ base: { versionId: V2, kind: 'working', publishedId: V1 } }) };
  });

  it('publishes the draft from the approval window, and not while there are unsaved changes', async () => {
    await open();
    expect(await page.locator('[data-base]').getAttribute('data-base')).toBe('working');
    await page.getByRole('button', { name: 'انقل البطل للأسفل' }).first().click();
    expect(await page.getByRole('button', { name: 'انشر' }).isDisabled()).toBe(true);
    await page.getByRole('button', { name: 'تراجع عن التعديلات' }).click();
    await page.getByRole('button', { name: 'انشر' }).click();
    expect(double.publishes).toEqual([]);
    await page.getByRole('dialog', { name: 'مراجعة قبل النشر' }).getByRole('button', { name: 'انشر الآن' }).click();
    await expect.poll(() => double.publishes).toEqual([V2]);
  });

  it('discards the draft after a question', async () => {
    await open();
    await page.getByRole('button', { name: 'تجاهل المسودة' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، تجاهلها' }).click();
    await expect.poll(() => double.discards).toBe(1);
  });
});

describe('English', () => {
  it('reads left to right, in English, and saves the same edit', async () => {
    await open('en');
    await page.getByRole('heading', { name: 'Customize store' }).waitFor();
    expect(await page.locator('html').getAttribute('dir')).toBe('ltr');
    await page.getByRole('button', { name: 'Move Hero down' }).first().click();
    await page.getByRole('button', { name: 'Hide FAQ' }).click();
    expect(await page.locator('[data-section="faq"]').textContent()).toContain('Hidden');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect.poll(() => double.saves.length).toBe(1);
    expect(double.saves[0]?.edit.pages?.[0]?.sections.map((s) => s.id)).toEqual(['faq', 'hero', 'about']);
    await page.getByText('The draft was saved and shows in the preview').waitFor();
    await page.screenshot({ path: `${SHOTS}customize-list.en.png`, fullPage: true });
  });

  it('switches the preview between desktop and phone width', async () => {
    await open('en');
    await page.getByRole('button', { name: 'Mobile' }).click();
    expect(await page.locator('.cz-stage').getAttribute('data-device')).toBe('mobile');
    const width = await page.locator('.cz-stage iframe').evaluate((frame) => frame.getBoundingClientRect().width);
    expect(width).toBeLessThanOrEqual(390);
    await page.getByRole('button', { name: 'Desktop' }).click();
    expect(await page.locator('.cz-stage').getAttribute('data-device')).toBe('desktop');
  });
});

describe('on a phone', () => {
  it('shows the editor and the preview as two tabs, with no sideways scroll', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open();
    await page.waitForSelector('.cz-sections');
    expect(await page.locator('.cz-preview').isVisible()).toBe(false);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}customize-list.mobile.png`, fullPage: true });
    await page.getByRole('group', { name: 'عرض' }).getByRole('button', { name: 'المعاينة' }).click();
    expect(await page.locator('.cz-preview').isVisible()).toBe(true);
    expect(await page.locator('.cz-side').isVisible()).toBe(false);
    await noHorizontalScroll();
    await page.setViewportSize({ width: 1280, height: 900 });
  });
});

describe('the whole run', () => {
  it('raised no script error and no console error', () => {
    expect(problems).toEqual([]);
  });
});
