// The customizer's version history, restore and approval window in real Chromium (spec 11.4.1; EDT-8, EDT-12):
// the history in plain words by source with the store's clock, the live version and the working draft marked,
// a restore that says it only makes a draft and is refused during a build and with unsaved changes, and the window
// before publishing that shows what changed and lets the merchant approve the AI's drafts with the design. In
// Arabic, in English and at phone width. The routes are answered by a double (page.route) so each state can be set
// and the requests the screen sends can be read; the real use cases are asked in test/themes/editor.
import { mkdir } from 'node:fs/promises';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startPanelRig, type PanelRig } from './rig.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const w = (ar: string, en: string): { ar: string; en: string } => ({ ar, en });
const V = (n: number): string => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;
const [LIVE, DRAFT, OLD_AI, OLD_STAFF, FAILED, STARTER, RESTORED] = [V(1), V(2), V(3), V(4), V(5), V(6), V(7)];
const [P1, P2] = [V(8), V(9)];

const hero = { id: 'hero', type: 'hero', name: w('البطل', 'Hero'), disabled: false, core: false, settings: {}, blocks: [] };
const T = (label: string) => ({ ar: label, en: label });

function editorBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    base: { versionId: DRAFT, kind: 'working', publishedId: LIVE },
    locked: false,
    canSave: true,
    view: {
      pages: [{ template: 'index', sections: [hero] }],
      fixed: [],
      sectionTypes: [{ type: 'hero', name: w('البطل', 'Hero'), addable: true, settings: [{ id: 'heading', type: 'text', label: T('Heading') }], blocks: [] }],
      theme: { groups: [], values: {} },
    },
    ...over,
  };
}

const WHEN = '2026-12-20T21:30:00.000Z';
const item = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, status: 'superseded', createdAt: WHEN, source: 'editor', actorKind: 'owner', mine: false, actorLabel: null, summary: null, working: false, live: false, ...over,
});
const HISTORY = {
  timeZone: 'Asia/Riyadh',
  items: [
    item(DRAFT, { status: 'passed', mine: true, working: true, summary: 'ألوان جديدة' }),
    item(LIVE, { status: 'published', source: 'ai', actorKind: 'ai_job', live: true, summary: 'مطعم قهوة' }),
    item(OLD_STAFF, { actorKind: 'staff', actorLabel: 'sara@example.com' }),
    item(STARTER, { source: 'starter', actorKind: 'owner' }),
    item(OLD_AI, { source: 'restore', actorKind: 'owner' }),
    item(FAILED, { status: 'failed', source: 'ai', actorKind: 'ai_job' }),
  ],
};
const CHANGES = {
  versionId: DRAFT,
  summary: {
    changed: true,
    sections: {
      added: [{ template: 'index', id: 'faq', type: 'faq', name: w('الأسئلة', 'FAQ') }],
      removed: [{ template: 'index', id: 'old', type: 'banner', name: w('الشريط', 'Banner') }],
      reordered: [{ template: 'index', sections: [] }],
      hidden: [{ template: '(layout)', id: 'footer', type: 'footer', name: w('التذييل', 'Footer') }],
      shown: [],
    },
    settings: { count: 3, names: [{ scope: 'theme', label: w('اللون الأساسي', 'Primary colour') }, { scope: 'section', section: w('البطل', 'Hero'), label: w('العنوان', 'Heading') }, { scope: 'section', section: w('البطل', 'Hero'), label: w('الارتفاع', 'Height') }] },
    images: { added: ['assets/a.png', 'assets/b.png'], changed: [], removed: [] },
  },
  suggested: { products: [{ id: P1, titleAr: 'كوب', titleEn: 'Mug' }, { id: P2, titleAr: 'صحن', titleEn: 'Plate' }], pages: [{ handle: 'about', titleAr: 'من نحن', titleEn: 'About us' }] },
};
const NO_CHANGES = { versionId: DRAFT, summary: { changed: false, sections: { added: [], removed: [], reordered: [], hidden: [], shown: [] }, settings: { count: 0, names: [] }, images: { added: [], changed: [], removed: [] } }, suggested: { products: [], pages: [] } };

const RESTORE = z.object({ versionId: z.string(), base: z.string() });
const PUBLISH = z.object({ versionId: z.string(), approve: z.object({ products: z.array(z.string()), pages: z.array(z.string()) }).optional() });

interface Double {
  get: { status: number; body: unknown };
  history: unknown;
  changes: unknown;
  restore: { status: number; body: unknown };
  restores: { versionId: string; base: string }[];
  publishes: z.infer<typeof PUBLISH>[];
  publishAnswer: unknown;
  discards: number;
}
const double: Double = { get: { status: 200, body: editorBody() }, history: HISTORY, changes: CHANGES, restore: { status: 200, body: { versionId: RESTORED, status: 'passed', problems: [] } }, restores: [], publishes: [], publishAnswer: { versionId: DRAFT, approved: { products: 0, pages: 0, failed: 0 } }, discards: 0 };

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
  // Only a refusal the double answers on purpose is allowed in the console: a policy refusal or a script error is not.
  page.on('console', (message) => {
    if (message.type() === 'error' && !/status of [45]\d\d/u.test(message.text())) problems.push(`console: ${message.text()}`);
  });
  await page.route(/\/v1\/stores\/[^/]+\/theme-editor/u, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^.*\/theme-editor/u, '');
    const method = request.method();
    if (method === 'GET' && path === '') return json(route, double.get.status, double.get.body);
    if (method === 'GET' && path === '/history') return json(route, 200, double.history);
    if (method === 'GET' && path === '/changes') return json(route, 200, double.changes);
    if (method === 'POST' && path === '/preview') return json(route, 200, { origin: rig.previewOrigin, expiresAt: '2030-01-01T00:00:00.000Z' });
    if (method === 'POST' && path === '/restore') {
      double.restores.push(RESTORE.parse(JSON.parse(request.postData() ?? '{}')));
      return json(route, double.restore.status, double.restore.body);
    }
    if (method === 'POST' && path === '/publish') {
      double.publishes.push(PUBLISH.parse(JSON.parse(request.postData() ?? '{}')));
      return json(route, 200, double.publishAnswer);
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
  double.history = HISTORY;
  double.changes = CHANGES;
  double.restore = { status: 200, body: { versionId: RESTORED, status: 'passed', problems: [] } };
  double.restores = [];
  double.publishes = [];
  double.discards = 0;
  double.publishAnswer = { versionId: DRAFT, approved: { products: 0, pages: 0, failed: 0 } };
});

async function open(language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/customize`);
  await page.reload();
  await page.waitForSelector('.cz-bar');
}

async function inside(selector: string): Promise<void> {
  const [box, view] = await page.evaluate((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return [r === undefined ? [0, 0, 0, 0] : [r.left, r.right, r.top, r.bottom], [window.innerWidth, window.innerHeight]] as const;
  }, selector);
  expect(box[0], `${selector} starts left of the screen`).toBeGreaterThanOrEqual(-1);
  expect(box[1], `${selector} ends right of the screen`).toBeLessThanOrEqual((view[0] ?? 0) + 1);
}

async function noHorizontalScroll(): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(scroll, 'the screen scrolls sideways').toBeLessThanOrEqual(client ?? 0);
}

const history = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: /سجلّ النسخ|Version history/u });
const review = (): ReturnType<Page['getByRole']> => page.getByRole('dialog', { name: /مراجعة قبل النشر|Review before publishing/u });

describe('set-up', () => {
  it('registers a merchant and makes a store', async () => {
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-signup');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', 'reviewer@example.com');
    await page.fill('#password', 'correct horse battery');
    await page.click('#auth-submit');
    await page.waitForSelector('#step-codes:not(.hidden)');
    await page.click('#codes-done');
    await page.waitForSelector('#hero-input');
    await page.fill('#hero-input', 'متجر المراجعة');
    await page.click('#hero-send');
    await page.waitForURL(/#\/p\//u);
    await page.goto(`${rig.origin}/panel/`);
    await page.getByRole('link', { name: 'متجر المراجعة' }).click();
    await page.waitForURL(/#\/stores\/[^/]+$/u);
    storeId = /#\/stores\/([^/]+)/u.exec(page.url())?.[1] ?? '';
    expect(storeId).toMatch(/^[0-9a-f-]{36}$/u);
  });
});

describe('the history, in Arabic', () => {
  it('says each version in plain words, with the store clock, and marks the live one and the working draft', async () => {
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    await history().waitFor();
    const rows = history().locator('.cz-history-item');
    await expect.poll(() => rows.count()).toBe(6);
    const text = async (id: string): Promise<string> => (await history().locator(`[data-version="${id}"]`).textContent()) ?? '';
    expect(await text(DRAFT)).toContain('تعديلك');
    expect(await text(DRAFT)).toContain('مسودة العمل');
    expect(await text(DRAFT)).toContain('ألوان جديدة');
    expect(await text(LIVE)).toContain('تعديل الذكاء');
    expect(await text(LIVE)).toContain('المنشورة الآن');
    expect(await text(OLD_STAFF)).toContain('تعديل sara@example.com');
    expect(await text(STARTER)).toContain('قالب جاهز');
    expect(await text(OLD_AI)).toContain('استعادة');
    expect(await text(FAILED)).toContain('لم تجتز الفحص');
    // The time is the store's (Riyadh is three hours ahead of UTC: that evening is already past midnight there).
    const [shown, utc] = await page.evaluate((iso) => {
      const at = new Date(iso);
      const format = (timeZone: string): string => new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(at);
      return [format('Asia/Riyadh'), format('UTC')];
    }, WHEN);
    expect(shown).not.toBe(utc);
    expect(await text(LIVE)).toContain(shown);
    expect(await page.locator('html').getAttribute('dir')).toBe('rtl');
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}customize-history.ar.png` });
  });

  it('restores an old version only after saying it makes a draft and publishes nothing, held to the base it opened on', async () => {
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    const old = history().locator(`[data-version="${OLD_STAFF}"]`);
    await old.getByRole('button', { name: /^استعادة نسخة/u }).click();
    const ask = page.getByRole('alertdialog');
    expect(await ask.textContent()).toContain('لا يُنشر شيء');
    expect(double.restores).toEqual([]);
    await ask.getByRole('button', { name: 'نعم، أنشئ المسودة' }).click();
    await expect.poll(() => double.restores).toEqual([{ versionId: OLD_STAFF, base: DRAFT }]);
    expect(double.publishes).toEqual([]);
    await page.getByText('أُنشئت مسودة من النسخة القديمة').waitFor();
    await expect.poll(() => history().count()).toBe(0);
  });

  it('does not restore when the question is answered no', async () => {
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    await history().locator(`[data-version="${OLD_STAFF}"]`).getByRole('button', { name: /^استعادة نسخة/u }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'إلغاء' }).click();
    expect(double.restores).toEqual([]);
  });

  it('cannot restore the open version, a version that failed, or anything with unsaved changes', async () => {
    await open();
    await page.getByRole('button', { name: 'عدّل البطل' }).first().click();
    await page.getByRole('group', { name: 'Heading' }).getByLabel('العربية').fill('changed');
    await page.getByRole('button', { name: /رجوع/u }).click();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    for (const id of [DRAFT, FAILED, OLD_STAFF]) expect(await history().locator(`[data-version="${id}"] button`).isDisabled(), id).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'تراجع عن التعديلات' }).click();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    expect(await history().locator(`[data-version="${OLD_STAFF}"] button`).isDisabled()).toBe(false);
    expect(await history().locator(`[data-version="${DRAFT}"] button`).isDisabled()).toBe(true);
    expect(await history().locator(`[data-version="${FAILED}"] button`).isDisabled()).toBe(true);
  });

  it('is refused during a build: the banner says so and every restore is off', async () => {
    double.get = { status: 200, body: editorBody({ locked: true }) };
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    await history().getByText('يجري بناء في متجرك الآن').waitFor();
    for (const id of [LIVE, OLD_STAFF, STARTER]) expect(await history().locator(`[data-version="${id}"] button`).isDisabled(), id).toBe(true);
    expect(double.restores).toEqual([]);
  });

  it('shows the server refusal when the draft moved, and keeps the history open', async () => {
    double.restore = { status: 409, body: { code: 'theme.draft_moved', message: 'تغيّرت المسودة منذ فتحت الصفحة. حدّث الصفحة' } };
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    await history().locator(`[data-version="${OLD_STAFF}"]`).getByRole('button', { name: /^استعادة نسخة/u }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'نعم، أنشئ المسودة' }).click();
    await history().getByRole('alert').waitFor();
    await expect.poll(() => history().count()).toBe(1);
  });
});

describe('the approval window, in Arabic', () => {
  it('shows what changed against the published version before anything goes live', async () => {
    await open();
    await page.getByRole('button', { name: 'انشر' }).click();
    await review().waitFor();
    await review().locator('[data-change="added"]').waitFor();
    expect(await review().locator('[data-change="added"]').textContent()).toContain('الأسئلة');
    expect(await review().locator('[data-change="removed"]').textContent()).toContain('الشريط');
    expect(await review().locator('[data-change="hidden"]').textContent()).toContain('الرأس والتذييل');
    expect(await review().locator('[data-change="reordered"]').textContent()).toContain('الصفحة الرئيسية');
    expect(await review().locator('[data-change="settings"]').textContent()).toMatch(/(3|٣) إعدادًا تغيّر/u);
    expect(await review().textContent()).toContain('اللون الأساسي');
    expect(await review().textContent()).toContain('البطل: العنوان');
    expect(await review().locator('[data-change="images"]').textContent()).toContain('صورة جديدة');
    expect(double.publishes).toEqual([]);
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}customize-review.ar.png` });
  });

  it('offers the AI drafts unchosen, publishes only what was chosen with the design, and tells how many went live', async () => {
    double.publishAnswer = { versionId: DRAFT, approved: { products: 1, pages: 1, failed: 0 } };
    await open();
    await page.getByRole('button', { name: 'انشر' }).click();
    const products = review().locator('[data-suggested="products"] input[type="checkbox"]');
    const pages = review().locator('[data-suggested="pages"] input[type="checkbox"]');
    await expect.poll(() => products.count()).toBe(2);
    expect(await products.evaluateAll((boxes) => boxes.map((b) => b instanceof HTMLInputElement && b.checked))).toEqual([false, false]);
    await review().getByLabel('كوب').check();
    await pages.first().check();
    await review().getByRole('button', { name: 'انشر الآن' }).click();
    await expect.poll(() => double.publishes).toEqual([{ versionId: DRAFT, approve: { products: [P1], pages: ['about'] } }]);
    await page.getByText('نُشر التصميم، واعتُمد').waitFor();
  });

  it('approves every suggestion together with one choice, and a choice of none sends no approval', async () => {
    await open();
    await page.getByRole('button', { name: 'انشر' }).click();
    await review().getByLabel('اعتمد كل المقترحات').check();
    await expect.poll(() => review().locator('[data-suggested] input:checked').count()).toBe(3);
    await review().getByLabel('اعتمد كل المقترحات').uncheck();
    await expect.poll(() => review().locator('[data-suggested] input:checked').count()).toBe(0);
    await review().getByRole('button', { name: 'انشر الآن' }).click();
    await expect.poll(() => double.publishes).toEqual([{ versionId: DRAFT }]);
  });

  it('says the approvals that could not be made stay drafts', async () => {
    double.publishAnswer = { versionId: DRAFT, approved: { products: 0, pages: 0, failed: 2 } };
    await open();
    await page.getByRole('button', { name: 'انشر' }).click();
    await review().getByLabel('اعتمد كل المقترحات').check();
    await review().getByRole('button', { name: 'انشر الآن' }).click();
    await page.getByText('وبقيت مسودات').waitFor();
  });

  it('can be left without publishing, and says plainly when the design has no difference', async () => {
    double.changes = NO_CHANGES;
    await open();
    await page.getByRole('button', { name: 'انشر' }).click();
    await review().getByText('لا فرق في التصميم').waitFor();
    await review().getByRole('button', { name: 'ليس الآن' }).click();
    await expect.poll(() => review().count()).toBe(0);
    expect(double.publishes).toEqual([]);
  });
});

async function arrive(word: string): Promise<void> {
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/customize?confirm=${word}`);
  await page.reload();
  await page.waitForSelector('.cz-bar');
}

describe('arriving from the preview bar', () => {
  it('opens the approval window for «نشر» and acts only when the merchant presses its button', async () => {
    await arrive('publish');
    await review().waitFor();
    await review().locator('[data-change="added"]').waitFor();
    expect(double.publishes).toEqual([]);
    expect(page.url()).not.toContain('confirm=');
    await review().getByRole('button', { name: 'انشر الآن' }).click();
    await expect.poll(() => double.publishes.length).toBe(1);
  });

  it('does not ask again after a reload, since the address was cleaned', async () => {
    await arrive('publish');
    await review().waitFor();
    await page.reload();
    await page.waitForSelector('.cz-bar');
    await expect.poll(() => review().count()).toBe(0);
  });

  it('opens the discard question for «تجاهل» and discards only on yes', async () => {
    await arrive('discard');
    const ask = page.getByRole('alertdialog');
    await ask.waitFor();
    expect(double.discards).toBe(0);
    await ask.getByRole('button', { name: 'نعم، تجاهلها' }).click();
    await expect.poll(() => double.discards).toBe(1);
  });

  it('says plainly when there is no draft, or a build is running, and does nothing', async () => {
    double.get = { status: 200, body: editorBody({ base: { versionId: LIVE, kind: 'published', publishedId: LIVE } }) };
    await arrive('publish');
    await page.locator('[data-refused="confirm"]').waitFor();
    expect(await page.locator('[data-refused="confirm"]').textContent()).toContain('لا توجد مسودة');
    double.get = { status: 200, body: editorBody({ locked: true }) };
    await arrive('discard');
    expect(await page.locator('[data-refused="confirm"]').textContent()).toContain('يجري بناء');
    expect([double.publishes.length, double.discards]).toEqual([0, 0]);
  });

  it('is the same in English and on a phone', async () => {
    await page.evaluate(() => localStorage.setItem('nobel.uiLanguage', 'en'));
    await page.setViewportSize({ width: 390, height: 800 });
    await arrive('publish');
    await review().waitFor();
    expect(await review().textContent()).toContain('Review before publishing');
    await inside('.cz-review');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.evaluate(() => localStorage.setItem('nobel.uiLanguage', 'ar'));
  });
});

describe('English', () => {
  it('reads the history and the window left to right, in English', async () => {
    await open('en');
    await page.getByRole('button', { name: 'Version history' }).click();
    await history().waitFor();
    const text = async (id: string): Promise<string> => (await history().locator(`[data-version="${id}"]`).textContent()) ?? '';
    expect(await text(DRAFT)).toContain('Your edit');
    expect(await text(DRAFT)).toContain('Working draft');
    expect(await text(LIVE)).toContain('AI edit');
    expect(await text(LIVE)).toContain('Live now');
    expect(await text(OLD_STAFF)).toContain('Edit by sara@example.com');
    expect(await text(STARTER)).toContain('Ready theme');
    expect(await text(OLD_AI)).toContain('Restore');
    expect(await page.locator('html').getAttribute('dir')).toBe('ltr');
    await page.screenshot({ path: `${SHOTS}customize-history.en.png` });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Publish' }).click();
    await review().waitFor();
    expect(await review().textContent()).toContain('Sections added');
    expect(await review().textContent()).toContain('FAQ');
    expect(await review().textContent()).toContain('Suggested products');
    await page.screenshot({ path: `${SHOTS}customize-review.en.png` });
  });
});

describe('on a phone', () => {
  it('fits the history and the window in the screen width, with no sideways scroll', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    await open();
    await page.getByRole('button', { name: 'سجلّ النسخ' }).click();
    await history().waitFor();
    await inside('.cz-drawer');
    await noHorizontalScroll();
    await page.screenshot({ path: `${SHOTS}customize-history.mobile.png` });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'انشر' }).click();
    await review().waitFor();
    await inside('.cz-review');
    await noHorizontalScroll();
    expect(await review().evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(800);
    await page.screenshot({ path: `${SHOTS}customize-review.mobile.png` });
    await page.setViewportSize({ width: 1280, height: 900 });
  });
});

describe('the whole run', () => {
  it('raised no script error and no policy refusal, with the preview frame loaded', async () => {
    await open();
    await page.frameLocator('.cz-stage iframe').locator('h1').waitFor();
    expect(problems).toEqual([]);
  });
});
