// The m7 screens of the merchant panel, drawn in real Chromium over the real program: plan and usage, the CSV
// export, the store policies (saved text reaches the storefront escaped), the notifications after an order and
// the admin-access log. Each is looked at in Arabic and English, at 390 and 1440 wide: no horizontal scroll,
// no script error, no 5xx. Run in the `browser` service.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { chromium, type Browser, type Download, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { t, type Lang, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { bootArabfy, type Arabfy } from '../e2e/boot.ts';
import { seedMerchant, watch, type Seeded } from './m7-seed.ts';

let arabfy: Arabfy;
let browser: Browser;
let seeded: Seeded;
let merchant: Page;
const problems: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  seeded = await seedMerchant(arabfy, browser, 'm7-screens@example.com', problems, true);
  merchant = seeded.page;
  // The worker that makes the notice runs on a timer of its own: the screens are looked at once it has.
  await vi.waitFor(
    async () => {
      const made = await arabfy.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM panel_notifications WHERE store_id = $1', [seeded.storeId]);
      expect(Number(made.rows[0]?.n)).toBeGreaterThanOrEqual(1);
    },
    { timeout: 90_000, interval: 500 },
  );
}, 360_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

async function show(lang: Lang, width: number, area: string): Promise<void> {
  await merchant.setViewportSize({ width, height: 900 });
  await merchant.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), lang);
  await merchant.goto(`${arabfy.origin}/panel/#/stores/${seeded.storeId}/${area}`);
  await merchant.reload();
  await merchant.locator('main h1').first().waitFor();
}

/** Asks for the file, waits until the background job made it, and follows the link the panel then shows. */
async function exported(kind: string): Promise<Download> {
  await merchant.locator(`[data-export="${kind}"]`).click();
  const link = merchant.locator(`[data-export-job="${kind}"] [data-download]`);
  await link.waitFor({ timeout: 60_000 });
  const [download] = await Promise.all([merchant.waitForEvent('download'), link.click()]);
  return download;
}

async function bytesOf(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

const say = (lang: Lang, key: MessageKey, gaps?: Record<string, string | number>): string => t(lang, key, gaps);

async function expectFits(): Promise<void> {
  const widths = await merchant.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
  expect(widths.page, `horizontal scroll: page ${String(widths.page)} > window ${String(widths.window)}`).toBeLessThanOrEqual(widths.window);
}

const LOOKS: readonly (readonly [Lang, number])[] = [
  ['ar', 1440],
  ['ar', 390],
  ['en', 1440],
  ['en', 390],
];

describe('m7 screens in the panel', () => {
  for (const [lang, width] of LOOKS) {
    describe(`${lang} at ${String(width)}`, () => {
      it('draws plan and usage with its bars and the three exports', async () => {
        await show(lang, width, 'plan');
        expect(await merchant.locator('main h1').first().innerText()).toBe(say(lang, 'plan.title'));
        await merchant.locator('main progress').first().waitFor();
        expect(await merchant.locator('main').innerText()).toContain(say(lang, 'plan.orders'));
        expect(await merchant.locator('[data-export]').count()).toBe(3);
        await expectFits();
        expect(await merchant.evaluate(() => document.documentElement.dir)).toBe(lang === 'ar' ? 'rtl' : 'ltr');
      });

      it('draws the three policies, each with its two texts and a link to the live page', async () => {
        await show(lang, width, 'policies');
        for (const kind of ['return', 'privacy', 'contact'] as const) {
          const card = merchant.locator(`form[data-policy="${kind}"]`);
          await card.waitFor();
          expect(await card.locator('textarea').count()).toBe(2);
          expect(await card.getByRole('link').getAttribute('href')).toBe(`${seeded.storeOrigin}/policies/${kind}`);
        }
        await expectFits();
      });

      it('lists the notice of the order, unread, with a count in the frame', async () => {
        await show(lang, width, 'notifications');
        await merchant.locator('.notice-item[data-read="no"]').first().waitFor();
        expect(await merchant.locator('.nav .count').first().innerText()).toMatch(/^[1-9]\d*$/u);
        await expectFits();
      });

      it('draws the admin-access log in its empty state', async () => {
        await show(lang, width, 'admin-access');
        await merchant.getByText(say(lang, 'access.empty')).waitFor();
        await expectFits();
      });
    });
  }

  it('downloads the orders as a CSV that starts with the byte order mark, in Arabic headers', async () => {
    await show('ar', 1440, 'plan');
    const download = await exported('list-orders');
    const bytes = await bytesOf(download);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = bytes.toString('utf8').slice(1);
    const header = text.split('\r\n')[0] ?? '';
    expect(header).toMatch(/\p{Script=Arabic}/u);
    expect(header).not.toMatch(/\p{Script=Latin}/u);
    expect(text).toContain('سعد العتيبي');
    expect(download.suggestedFilename()).toMatch(/^orders-\d{4}-\d{2}-\d{2}\.csv$/u);
  });

  it('downloads the products as a CSV with English headers when the panel is in English', async () => {
    await show('en', 1440, 'plan');
    const download = await exported('list-products');
    const text = (await bytesOf(download)).toString('utf8');
    expect(text.charCodeAt(0)).toBe(0xfeff);
    const header = text.slice(1).split('\r\n')[0] ?? '';
    expect(header).toMatch(/[A-Za-z]/u);
    expect(header).not.toMatch(/\p{Script=Arabic}/u);
  });

  it('saves a policy once (a double click sends one request) and the storefront shows its text escaped', async () => {
    await show('ar', 1440, 'policies');
    const writes: string[] = [];
    merchant.on('request', (request) => {
      if (request.method() === 'PUT' && request.url().includes('/policies/')) writes.push(request.url());
    });
    const card = merchant.locator('form[data-policy="return"]');
    await card.locator('textarea').first().fill('نرجع المنتج خلال 7 أيام <b>x</b> & "q"');
    await card.locator('textarea').nth(1).fill('Returns within 7 days <i>y</i>');
    await card.getByRole('button', { name: say('ar', 'policies.save') }).dblclick();
    await merchant.getByText(say('ar', 'policies.saved')).waitFor();
    expect(writes).toHaveLength(1);
    expect(await card.getByText(say('ar', 'policies.custom')).count()).toBe(1);

    const shop = await seeded.context.newPage();
    watch(shop, 'storefront', problems);
    await shop.goto(`${seeded.storeOrigin}/policies/return?lang=ar`);
    const html = await shop.content();
    expect(html).toContain('نرجع المنتج خلال 7 أيام');
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
    expect(await shop.locator('b', { hasText: 'x' }).count()).toBe(0);
    await shop.close();
  });

  it('warns at once about a blank left in a policy («[عدد]»), points at it, and will not save it', async () => {
    await show('ar', 390, 'policies');
    const card = merchant.locator('form[data-policy="contact"]');
    await card.waitFor();
    // The ready text says plainly what it assumes, and has no blank of its own.
    expect(await card.locator('[data-blanks]').count()).toBe(0);
    expect(await card.getByText(say('ar', 'policies.templateContact')).count()).toBe(1);
    await card.locator('textarea').first().fill('نردّ خلال [عدد] ساعات');
    const warning = card.locator('[data-blanks]');
    await warning.waitFor();
    expect(await warning.textContent()).toContain('[عدد]');
    expect(await card.getByRole('button', { name: say('ar', 'policies.save') }).isDisabled()).toBe(true);
    await card.locator('textarea').first().fill('نردّ خلال 24 ساعة');
    expect(await card.locator('[data-blanks]').count()).toBe(0);
    expect(await card.getByRole('button', { name: say('ar', 'policies.save') }).isDisabled()).toBe(false);
    await expectFits();
  });

  it('marks one notice read, then all, and the count in the frame follows', async () => {
    for (const n of [7, 8]) {
      await arabfy.admin.query(
        "INSERT INTO panel_notifications (store_id, id, idempotency_key, kind, entity_type, entity_id, params, created_at) VALUES ($1, $2, $3, 'overdue_order', 'order', $2, $4::jsonb, now())",
        [seeded.storeId, randomUUID(), `m7-test-${String(n)}`, JSON.stringify({ number: n })],
      );
    }
    await show('en', 390, 'notifications');
    const unread = merchant.locator('.notice-item[data-read="no"]');
    await unread.first().waitFor();
    const before = await unread.count();
    expect(before).toBeGreaterThanOrEqual(3);
    await unread.first().getByRole('button', { name: say('en', 'notices.mark') }).click();
    await expect.poll(() => unread.count()).toBe(before - 1);
    await merchant.getByRole('button', { name: say('en', 'notices.markAll') }).click();
    await merchant.getByText(say('en', 'notices.allRead')).waitFor();
    expect(await unread.count()).toBe(0);
    await expect.poll(() => merchant.locator('.nav .count').count()).toBe(0);
    await expectFits();
  });

  it('had no script error and no server error anywhere', () => {
    expect(problems).toEqual([]);
  });
});
