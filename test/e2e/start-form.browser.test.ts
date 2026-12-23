// DSN-14 (design system section 5), in a real browser over the whole program (boot.ts): the start form of a ready
// theme. It asks for three things and folds the rest; it opens on the theme's own colours and fonts and sends
// `theme` for what the merchant keeps; a colour the merchant picks is applied and made readable on that theme; and
// while the store is being made the form says so over itself and takes no second press. Run in the `browser` service.
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { contrastRatio } from '../../src/modules/themes/domain/colour.ts';
import { bootArabfy, type Arabfy } from './boot.ts';

const EMAIL = 'start-form-merchant@example.com';
const PASSWORD = 'correct horse battery';
const SHOTS = process.env['SHOT_DIR'];
const Sent = z.looseObject({ palette: z.unknown(), fonts: z.unknown(), owner: z.unknown().optional(), snoonuUrl: z.unknown().optional() });
const Settings = z.looseObject({ current: z.record(z.string(), z.unknown()) });

let arabfy: Arabfy;
let browser: Browser;
let page: Page;
const pageErrors: string[] = [];
const sent: z.infer<typeof Sent>[] = [];
/** What the next start request meets: refused before it reaches the server, or held for a moment and let through. */
let next: 'refuse' | 'hold' = 'refuse';

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.route(/\/api\/sanono\/[^/]+\/start$/u, async (route: Route) => {
    sent.push(Sent.parse(route.request().postDataJSON()));
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (next === 'refuse') await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'تعذّر البدء الآن. حاول بعد قليل.' }) });
    else await route.continue();
  });
  await page.goto(`${arabfy.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', EMAIL);
  await page.fill('#password', PASSWORD);
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#view-dashboard:not(.hidden)');
  await arabfy.admin.query('UPDATE accounts SET email_confirmed_at = now() WHERE email = $1', [EMAIL]);
  await page.click('#home-all-templates');
  await page.waitForSelector('#view-sanono:not(.hidden)');
  await page.locator('.sanono-tab', { hasText: 'عناية وجمال' }).click();
  const card = page.locator('.sanono-card.sanono-live', { has: page.getByRole('heading', { name: 'ميزون' }) });
  await card.getByRole('button', { name: 'ابدأ', exact: true }).click();
  await page.getByRole('heading', { name: 'ابدأ متجرك' }).waitFor();
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

const sheet = (): ReturnType<Page['locator']> => page.locator('.sanono-sheet');
const shot = async (name: string): Promise<void> => {
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

describe('DSN-14: the start form of a ready theme', () => {
  it('shows the three things a store needs and folds the rest, with no second sign-in', async () => {
    const shown = await sheet().locator('input:visible, select:visible').evaluateAll((all) => all.map((one) => one.closest('label')?.querySelector('span')?.textContent ?? ''));
    expect(shown).toEqual(['اسم المتجر', 'الدولة', 'واتساب']);
    expect(await sheet().locator('details.sanono-fold').evaluateAll((all) => all.map((one) => [one.querySelector('strong')?.textContent, one.hasAttribute('open')]))).toEqual([
      ['الشعار والألوان والخطوط', false],
      ['تفاصيل إضافية', false],
    ]);
    expect(await sheet().getByText('الإيميل').count()).toBe(0);
    expect(await sheet().getByText('كلمة المرور').count()).toBe(0);
    await shot('start-form-closed');
  });

  it('opens on the theme’s own colours and fonts', async () => {
    await sheet().getByText('الشعار والألوان والخطوط').click();
    expect(await sheet().getByRole('radio', { name: 'ألوان التصميم' }).getAttribute('aria-checked')).toBe('true');
    const fonts = await sheet().locator('.sanono-font[aria-checked="true"] small').allTextContents();
    expect(fonts).toEqual(['خط التصميم', 'خط التصميم']);
    await shot('start-form-look');
  });

  it('says it is working over the form, takes no second press, and gives the form back with the reason on a refusal', async () => {
    await sheet().getByLabel('اسم المتجر').fill('ميزون العود');
    await sheet().getByLabel('واتساب', { exact: true }).fill('0501234567');
    await sheet().getByLabel('الدولة').selectOption('SA');
    const use = sheet().getByRole('button', { name: 'استخدم مجانًا' });
    await use.click();
    const busy = sheet().locator('.sanono-busy');
    await busy.waitFor({ state: 'visible' });
    expect(await busy.textContent()).toContain('نجهّز متجرك');
    expect(await use.isDisabled()).toBe(true);
    expect(await sheet().getAttribute('aria-busy')).toBe('true');
    // The layer covers the form: a press where the button is lands on the layer.
    const box = await use.boundingBox();
    if (box === null) throw new Error('no button');
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x ?? 0, y ?? 0)?.closest('.sanono-busy') !== null, [box.x + box.width / 2, box.y + box.height / 2])).toBe(true);
    await shot('start-form-waiting');
    await busy.waitFor({ state: 'hidden' });
    expect(await sheet().locator('.sanono-error').textContent()).toContain('تعذّر البدء الآن');
    expect(await use.isDisabled()).toBe(false);
    // What was sent while the merchant had touched no colour or font: the theme's own, and nothing the server does not read.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.palette).toBe('theme');
    expect(sent[0]?.fonts).toEqual({ ar: 'theme', en: 'theme' });
    expect(sent[0]?.owner).toBeUndefined();
    expect(sent[0]?.snoonuUrl).toBeUndefined();
  });

  it('applies a brand colour the merchant picks, readable on the theme’s dark page, and his font', async () => {
    next = 'hold';
    await sheet().getByRole('radio', { name: 'فحمي وزعفراني' }).click();
    await sheet().locator('.sanono-font', { hasText: 'Cairo' }).first().click();
    await sheet().getByRole('button', { name: 'استخدم مجانًا' }).click();
    await sheet().locator('.sanono-busy').waitFor({ state: 'visible' });
    await page.waitForURL(/#\/p\/[0-9a-f-]{36}/u, { timeout: 120_000 });
    const storeId = /#\/p\/([0-9a-f-]{36})/u.exec(page.url())?.[1] ?? '';
    const row = await arabfy.admin.query<{ content: string }>("SELECT content FROM theme_files WHERE store_id = $1 AND path = 'config/settings_data.json' LIMIT 1", [storeId]);
    const settings = Settings.parse(JSON.parse(row.rows[0]?.content ?? '{}')).current;
    const colour = (id: string): string => z.string().parse(settings[id]);
    // Charcoal (#1f1a17) is the page's own darkness on this theme: it comes out as a shade that reads there.
    expect(colour('color_primary')).not.toBe('#1f1a17');
    for (const paper of [colour('color_background'), colour('color_surface')]) {
      expect(contrastRatio(colour('color_primary'), paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colour('color_accent'), paper)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(colour('color_on_primary'), colour('color_primary'))).toBeGreaterThanOrEqual(4.5);
    expect(settings['font_ar']).toBe('Cairo');
    // The rest of the look is still the theme's.
    expect(settings['font_heading_family']).toBe('El Messiri');
    expect(colour('color_background')).toBe('#14110f');
    expect(pageErrors).toEqual([]);
  }, 180_000);
});
