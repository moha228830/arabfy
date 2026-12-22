// EDT-15 (spec 11.4.1), the defect behind it: a merchant typed a heading in the customizer and «احفظ المسودة»
// answered that the draft failed the quality check, because the language gate read the heading as theme text
// and every page is drawn in both languages. The earlier browser test of the customizer (EDT-12) answers the
// routes itself (page.route) and could not see it. This one has no double: the real program (boot.ts), the
// real customizer, the real gate, publish, and the storefront in both languages.
//
//   type an Arabic and an English heading, save the draft, publish -> the Arabic page shows the Arabic one,
//   the English page the English one
//   type only the Arabic one -> the English page shows the theme's own translated line, never Arabic
//   an English heading typed once (the old plain-string form) -> accepted, shown in both languages
//
// Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EditorState } from '../../apps/panel/src/api/theme-editor-schemas.ts';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'bilingual-merchant@example.com';
const PASSWORD = 'correct horse battery';
const STORE_NAME = 'متجر الشموع';
const HEADING_AR = 'أهلاً بكم في عالم الشموع';
const HEADING_EN = 'Welcome to the world of candles';

let arabfy: Arabfy;
let browser: Browser;
let merchantContext: BrowserContext;
let shopperContext: BrowserContext;
let merchant: Page;
let shopper: Page;
let storeId = '';
let storeOrigin = '';
const problems: string[] = [];

function watch(page: Page, who: string): void {
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(`${who} pageerror: ${error.message}`));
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

/** A merchant with a store made from the ready «الأساسي» theme, through the page's own forms. */
async function openStore(): Promise<void> {
  await merchant.goto(`${arabfy.origin}/`);
  await merchant.click('#ld-signup');
  await merchant.waitForSelector('#auth:not(.hidden)');
  await merchant.fill('#email', EMAIL);
  await merchant.fill('#password', PASSWORD);
  await merchant.click('#auth-submit');
  await merchant.waitForSelector('#step-codes:not(.hidden)');
  await merchant.click('#codes-done');
  await merchant.waitForSelector('#view-dashboard:not(.hidden)');
  await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [EMAIL]);
  await merchant.click('#home-all-templates');
  await merchant.waitForSelector('#view-sanono:not(.hidden)');
  const card = merchant.locator('.sanono-card.sanono-live', { has: merchant.getByRole('heading', { name: 'الأساسي' }) });
  await card.getByRole('button', { name: 'ابدأ', exact: true }).click();
  const sheet = merchant.locator('.sanono-sheet');
  await sheet.getByLabel('اسم المتجر').fill(STORE_NAME);
  await sheet.getByLabel('الدولة').selectOption('SA');
  await sheet.getByLabel('واتساب', { exact: true }).fill('0501234567');
  await sheet.getByLabel('الإيميل').fill(EMAIL);
  await sheet.getByLabel('كلمة المرور').fill(PASSWORD);
  await sheet.getByRole('button', { name: 'استخدم مجانًا' }).click();
  await merchant.waitForURL(/#\/p\/[0-9a-f-]{36}/u);
  storeId = /#\/p\/([0-9a-f-]{36})/u.exec(merchant.url())?.[1] ?? '';
  const row = await arabfy.admin.query<{ subdomain: string }>('SELECT subdomain FROM stores WHERE id = $1', [storeId]);
  await arabfy.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [storeId]);
  storeOrigin = arabfy.storeOrigin(row.rows[0]?.subdomain ?? '');
}

async function openHero(): Promise<void> {
  await merchant.goto(`${arabfy.origin}/panel/#/stores/${storeId}/customize`);
  await merchant.reload();
  await merchant.getByRole('button', { name: 'عدّل الواجهة الرئيسية' }).first().click();
}

const headingGroup = () => merchant.getByRole('group', { name: /^العنوان/u });

/** Saves the draft and publishes it through the review window; both must be accepted by the real gate. */
async function saveAndPublish(): Promise<void> {
  const saved = merchant.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/theme-editor/draft'));
  await merchant.getByRole('button', { name: 'احفظ المسودة' }).click();
  const answer = await saved;
  expect(answer.status()).toBe(200);
  expect(await answer.json()).toMatchObject({ status: 'passed', problems: [] });
  await merchant.getByText('حُفظت المسودة', { exact: false }).first().waitFor();
  await merchant.getByRole('button', { name: 'انشر' }).click();
  await merchant.getByRole('dialog', { name: 'مراجعة قبل النشر' }).getByRole('button', { name: 'انشر الآن' }).click();
  await merchant.getByRole('dialog', { name: 'مراجعة قبل النشر' }).waitFor({ state: 'hidden' });
}

/** The home page's heading in one language, once the page says what `ready` accepts (a publish takes a moment to reach the store). */
/** A request the panel itself would send, with the merchant's own session; a refusal throws with what the server said. */
async function inPage(method: 'GET' | 'PUT', path: string, body?: unknown): Promise<unknown> {
  const reply = await merchant.evaluate(
    async (request) => {
      const headers = { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' };
      const response = await fetch(request.path, { method: request.method, headers, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) });
      return { status: response.status, text: await response.text() };
    },
    { method, path, body },
  );
  if (reply.status !== 200) throw new Error(`${method} ${path}: ${String(reply.status)} ${reply.text}`);
  const parsed: unknown = JSON.parse(reply.text);
  return parsed;
}

async function heroText(lang: 'ar' | 'en', ready: (text: string) => boolean): Promise<string> {
  let text = '';
  await expect
    .poll(
      async () => {
        await shopper.goto(`${storeOrigin}/${lang === 'en' ? '?lang=en' : ''}`);
        text = ((await shopper.locator('h1.hero__title').first().textContent()) ?? '').trim();
        return ready(text);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return text;
}

describe('EDT-15: text typed in the customizer, in the real program', () => {
  it('opens a store and the hero in the customizer, with an Arabic and an English input for the heading', async () => {
    await openStore();
    await openHero();
    const group = headingGroup();
    await group.waitFor();
    expect(await group.getByLabel('العربية').getAttribute('dir')).toBe('rtl');
    expect(await group.getByLabel('الإنجليزية').getAttribute('dir')).toBe('ltr');
  });

  it('saves an Arabic and an English heading, and each page shows its own', async () => {
    await headingGroup().getByLabel('العربية').fill(HEADING_AR);
    await headingGroup().getByLabel('الإنجليزية').fill(HEADING_EN);
    await saveAndPublish();
    expect(await heroText('ar', (t) => t === HEADING_AR)).toBe(HEADING_AR);
    expect(await heroText('en', (t) => t === HEADING_EN)).toBe(HEADING_EN);
  });

  it('loads what was saved into the same two inputs', async () => {
    await openHero();
    await headingGroup().waitFor();
    expect(await headingGroup().getByLabel('العربية').inputValue()).toBe(HEADING_AR);
    expect(await headingGroup().getByLabel('الإنجليزية').inputValue()).toBe(HEADING_EN);
  });

  it('with only the Arabic heading, the English page shows the theme’s translated line and no Arabic', async () => {
    await headingGroup().getByLabel('الإنجليزية').fill('');
    await saveAndPublish();
    expect(await heroText('ar', (t) => t === HEADING_AR)).toBe(HEADING_AR);
    // The theme's own translated line, with the store's name in it (store data, in its own language).
    const english = await heroText('en', (t) => t !== HEADING_EN);
    expect(english).toBe(`Welcome to ${STORE_NAME}`);
    expect(english).not.toContain(HEADING_AR);
  });

  it('with only the English heading, the Arabic page shows the theme’s translated line and no English heading', async () => {
    await openHero();
    await headingGroup().getByLabel('العربية').fill('');
    await headingGroup().getByLabel('الإنجليزية').fill(HEADING_EN);
    await saveAndPublish();
    expect(await heroText('en', (t) => t === HEADING_EN)).toBe(HEADING_EN);
    const arabic = await heroText('ar', (t) => t !== HEADING_AR);
    expect(arabic).not.toMatch(/[A-Za-z]{2,}/u);
    expect(arabic).toContain(STORE_NAME);
  });

  it('accepts the plain string of the old form (an earlier save, or a theme written by the AI) the gate once refused', async () => {
    // The customizer now writes {ar, en}; a plain Arabic heading is drawn in the English page too, and that is the
    // merchant's own text, not the theme's. This is the request the page used to send, through the real route.
    const state = EditorState.parse(await inPage('GET', `/v1/stores/${storeId}/theme-editor`));
    const index = state.view.pages.find((page) => page.template === 'index');
    const sections = (index?.sections ?? []).map((section) => ({ id: section.id, type: section.type, disabled: section.disabled, settings: section.type === 'hero' ? { heading: 'عنوان عربي كتبه التاجر' } : section.settings }));
    const answer = await inPage('PUT', `/v1/stores/${storeId}/theme-editor/draft`, { base: state.base.versionId, edit: { pages: [{ template: 'index', sections }] } });
    expect(answer).toMatchObject({ status: 'passed', problems: [] });
  });

  it('keeps the form inside a phone’s width, the two inputs one above the other', async () => {
    await merchant.setViewportSize({ width: 390, height: 800 });
    await openHero();
    const group = headingGroup();
    await group.waitFor();
    const [ar, en] = await Promise.all([group.getByLabel('العربية').boundingBox(), group.getByLabel('الإنجليزية').boundingBox()]);
    expect(ar !== null && en !== null && en.y > ar.y + ar.height - 1).toBe(true);
    const [scroll, client] = await merchant.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(scroll).toBeLessThanOrEqual(client);
    expect((ar?.x ?? 0) + (ar?.width ?? 0)).toBeLessThanOrEqual(390);
    await merchant.setViewportSize({ width: 1280, height: 900 });
  });

  it('raised no script error', () => {
    expect(problems).toEqual([]);
  });
});
