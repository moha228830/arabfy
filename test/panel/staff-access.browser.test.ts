// Who sees what in the panel, and the small truths of its frame, in real Chromium over the panel rig:
//  - a staff member sees only the areas their permission groups reach (sidebar, phone bar and its menu, the
//    home doors), and a typed address to another area says plainly that the account has no access to it;
//  - the badge of a store that is under review is written, not the raw code;
//  - the store's name in the sidebar follows a save of the store's details.
// Run in the `browser` service.
// The functions handed to `evaluate` run in the page, so they cannot be lifted out of it.
// oxlint-disable unicorn/consistent-function-scoping
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const PASSWORD = 'correct horse battery';
const STORE = 'متجر الصلاحيات';

let rig: PanelRig;
let browser: Browser;
let owner: Page;
let staffContext: BrowserContext;
let staff: Page;
let storeId = '';
const problems: string[] = [];
const ar = (key: Parameters<typeof t>[1]): string => t('ar', key);
const en = (key: Parameters<typeof t>[1]): string => t('en', key);

async function signUp(context: BrowserContext, email: string): Promise<Page> {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (error) => problems.push(`${email} pageerror: ${error.message}`));
  await page.goto(`${rig.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', email);
  await page.fill('#password', PASSWORD);
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#hero-input');
  return page;
}

async function open(page: Page, area: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}${area === '' ? '' : `/${area}`}`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const sidebar = (page: Page): Promise<string[]> => page.locator('nav.nav a').allInnerTexts();

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  owner = await signUp(await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } }), 'owner-access@example.com');
  await owner.fill('#hero-input', STORE);
  await owner.click('#hero-send');
  await owner.waitForURL(/#\/p\//u);
  await owner.goto(`${rig.origin}/panel/`);
  await owner.getByRole('link', { name: STORE }).click();
  await owner.waitForURL(/#\/stores\/[^/]+$/u);
  storeId = /#\/stores\/([^/]+)/u.exec(owner.url())?.[1] ?? '';

  // A second account, made a member of the store with the catalog group alone (products and stock).
  staffContext = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  staff = await signUp(staffContext, 'staff-access@example.com');
  const accountText = await staff.evaluate(async () => (await fetch('/v1/account', { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).text());
  const accountId = z.object({ accountId: z.string() }).parse(JSON.parse(accountText)).accountId;
  const added = await owner.evaluate(
    async ([id, account]) => (await fetch(`/v1/stores/${id}/members`, { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' }, body: JSON.stringify({ accountId: account, groups: ['catalog'] }) })).status,
    [storeId, accountId] as const,
  );
  expect(added).toBe(201);
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

describe('the staff member sees what the permission groups reach', () => {
  it('the sidebar lists the overview, products, collections and media, and nothing else', async () => {
    await open(staff, '');
    expect(await sidebar(staff)).toEqual([ar('nav.home'), ar('nav.products'), ar('nav.collections'), ar('nav.media')]);
  });

  it('the home has no numbers of orders and only the doors the account may open', async () => {
    const doors = await staff.locator('.tile h2').allInnerTexts();
    expect(doors).toEqual([ar('nav.products'), ar('nav.collections'), ar('nav.media')]);
    expect(await staff.locator('.home-cards').count()).toBe(0);
  });

  it('the home does not ask for notifications, which are read with the orders (no 403 in the console), while the owner\'s home does', async () => {
    const asked = (page: Page): string[] => {
      const seen: string[] = [];
      page.on('request', (request) => {
        if (request.url().includes('/notifications')) seen.push(request.url());
      });
      return seen;
    };
    const refused: string[] = [];
    staff.on('response', (response) => {
      if (response.status() === 403) refused.push(response.url());
    });
    const staffAsked = asked(staff);
    await open(staff, '');
    await staff.locator('.tile h2').first().waitFor();
    await staff.waitForLoadState('networkidle');
    expect(staffAsked).toEqual([]);
    expect(refused).toEqual([]);
    const ownerAsked = asked(owner);
    await open(owner, '');
    await owner.waitForLoadState('networkidle');
    expect(ownerAsked.length).toBeGreaterThan(0);
  });

  it('the phone bar and its menu list the same areas', async () => {
    await staff.setViewportSize({ width: 390, height: 800 });
    await open(staff, '');
    expect(await staff.locator('nav.mobile-nav a').allInnerTexts()).toEqual([ar('nav.home'), ar('nav.products')]);
    await staff.locator('nav.mobile-nav button').click();
    expect(await staff.locator('.menu-drawer a').allInnerTexts()).toEqual([ar('nav.home'), ar('nav.products'), ar('nav.collections'), ar('nav.media')]);
    await staff.setViewportSize({ width: 1280, height: 900 });
  });

  it('the top bar keeps «العودة إلى سويها» on one line at 390 px, in both languages, and does not scroll sideways', async () => {
    await staff.setViewportSize({ width: 390, height: 800 });
    for (const language of ['ar', 'en'] as const) {
      await open(staff, '', language);
      const back = staff.locator('.topbar a[href="/"]');
      const words = (language === 'ar' ? ar : en)('top.back');
      expect(await back.innerText()).toBe(words);
      const box = await back.evaluate((element) => ({ height: element.getBoundingClientRect().height, line: Number.parseFloat(getComputedStyle(element).lineHeight) || 24, right: element.getBoundingClientRect().right, left: element.getBoundingClientRect().left, wide: document.documentElement.clientWidth }));
      // One line of text plus the button's own padding: never two lines.
      expect(box.height, language).toBeLessThan(box.line * 2);
      expect(box.left, language).toBeGreaterThanOrEqual(0);
      expect(box.right, language).toBeLessThanOrEqual(box.wide);
      expect(await staff.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), language).toBe(true);
    }
    await staff.setViewportSize({ width: 1280, height: 900 });
  });

  it('a typed address to an area the account cannot open says so, and does not say the screen failed to load', async () => {
    for (const area of ['orders', 'content', 'settings', 'plan', 'general', 'admin-access', 'staff', 'notifications', 'customize']) {
      await open(staff, area);
      await staff.getByRole('heading', { name: ar('noaccess.title') }).waitFor();
      const body = await staff.locator('main').innerText();
      expect(body, area).toContain(ar('noaccess.body'));
      expect(body, area).not.toContain(ar('state.error'));
      expect(await staff.locator('[role="alert"]').count(), area).toBe(0);
    }
    await open(staff, 'products');
    expect(await staff.locator('main h1').innerText()).toBe(ar('nav.products'));
  });

  it('the owner still sees every area (the eighteen of before and the customers, the abandoned carts, the tax screen, the reports, the visits, the developers area, the activity log and five marketing screens (loyalty waits for the shoppers\' sign-in) and the pixels and WhatsApp screen)', async () => {
    await open(owner, '');
    expect((await sidebar(owner)).length).toBe(32);
  });
});

describe('the store badge', () => {
  it('says "under review" in both languages, not the raw code', async () => {
    await open(owner, '');
    expect(await owner.locator('.page-head .pill').innerText()).toBe(ar('store.status.pending_review'));
    await open(owner, '', 'en');
    expect(await owner.locator('.page-head .pill').innerText()).toBe(en('store.status.pending_review'));
    expect(await owner.locator('main').innerText()).not.toContain('pending_review');
  });
});

describe('the name in the sidebar', () => {
  it('follows a save of the store details without a reload', async () => {
    await open(owner, 'general');
    expect(await owner.locator('.nav .store-name').innerText()).toBe(STORE);
    await owner.getByLabel(ar('general.name.ar')).fill('اسم جديد للمتجر');
    await owner.getByRole('button', { name: ar('general.save') }).click();
    await owner.locator('.nav .store-name', { hasText: 'اسم جديد للمتجر' }).waitFor();
  });
});

const ITEMS = z.object({ items: z.array(z.object({ handle: z.string(), status: z.string() })) });

/** One authenticated call of /v1 from the owner's page. */
async function ownerCall(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  return owner.evaluate(
    async ([verb, url, payload]) => {
      const reply = await fetch(url ?? '', { method: verb, headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' }, ...(payload === undefined ? {} : { body: payload }) });
      return reply.status === 204 ? null : await reply.json();
    },
    [method, `/v1/stores/${storeId}${path}`, body === undefined ? undefined : JSON.stringify(body)] as const,
  );
}

/** Where the keyboard is, as the button's own words (or the tag when it is not a button). */
const focused = (page: Page): Promise<string> => page.evaluate(() => (document.activeElement instanceof HTMLButtonElement ? (document.activeElement.textContent ?? '') : (document.activeElement?.tagName ?? '')));
const insideBox = (page: Page): Promise<boolean> => page.evaluate(() => document.activeElement?.closest('[role="alertdialog"]') !== null);

describe('the panel asks with its own box, never the browser\'s', () => {
  const natives: string[] = [];

  it('archiving the ticked products asks in a labelled box that keeps the keyboard, answers "no" to Escape and "yes" to its button', async () => {
    owner.on('dialog', (dialog) => {
      natives.push(dialog.message());
      void dialog.dismiss();
    });
    for (const n of [1, 2]) await ownerCall('POST', '/catalog/products', { titleEn: `Box ${String(n)}`, handle: `box-${String(n)}` });
    await open(owner, 'products');
    await owner.getByLabel(ar('bulk.select.all')).check();
    const archive = owner.getByRole('button', { name: ar('bulk.archive'), exact: true });
    await archive.click();
    const box = owner.getByRole('alertdialog', { name: ar('confirm.title') });
    await box.waitFor();
    expect(await box.innerText()).toContain('أرشفة 2 منتج');
    expect(await box.getAttribute('aria-describedby')).not.toBeNull();
    expect(await box.getByRole('button').allInnerTexts()).toEqual([ar('confirm.no'), ar('confirm.yes')]);
    // The safe button has the keyboard first, and Tab never leaves the box (either way round).
    expect(await focused(owner)).toBe(ar('confirm.no'));
    await owner.keyboard.press('Tab');
    expect(await focused(owner)).toBe(ar('confirm.yes'));
    await owner.keyboard.press('Tab');
    expect(await focused(owner)).toBe(ar('confirm.no'));
    await owner.keyboard.press('Shift+Tab');
    expect(await focused(owner)).toBe(ar('confirm.yes'));
    expect(await insideBox(owner)).toBe(true);
    // Escape is "no": nothing was written, and the keyboard is back on the button that asked.
    await owner.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    expect(await focused(owner)).toBe(ar('bulk.archive'));
    const before = ITEMS.parse(await ownerCall('GET', '/catalog/products?status=archived'));
    expect(before.items).toHaveLength(0);
    // The button says yes.
    await archive.click();
    await box.getByRole('button', { name: ar('confirm.yes') }).click();
    await box.waitFor({ state: 'detached' });
    await expect.poll(async () => ITEMS.parse(await ownerCall('GET', '/catalog/products?status=archived')).items.length).toBe(2);
    expect(natives).toEqual([]);
  });

  it('revoking an invitation and removing a member ask the same way, and "no" changes nothing', async () => {
    await ownerCall('POST', '/staff/invites', { email: 'later@example.com', groups: ['orders'] });
    await open(owner, 'staff');
    const invites = owner.locator('table', { has: owner.getByText('later@example.com') });
    await invites.getByRole('button', { name: ar('staff.revoke') }).click();
    const box = owner.getByRole('alertdialog', { name: ar('confirm.title') });
    await box.waitFor();
    expect(await box.innerText()).toContain('later@example.com');
    await box.getByRole('button', { name: ar('confirm.no') }).click();
    await box.waitFor({ state: 'detached' });
    expect(await owner.getByText('later@example.com').count()).toBe(1);
    await invites.getByRole('button', { name: ar('staff.revoke') }).click();
    await box.getByRole('button', { name: ar('confirm.yes') }).click();
    await owner.getByText('later@example.com').waitFor({ state: 'detached' });

    const member = owner.getByRole('row', { name: /staff-access@example\.com/u });
    await member.getByRole('button', { name: ar('staff.remove') }).click();
    await box.waitFor();
    expect(await box.innerText()).toContain('staff-access@example.com');
    await owner.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    expect(await member.count()).toBe(1);
    await member.getByRole('button', { name: ar('staff.remove') }).click();
    await box.getByRole('button', { name: ar('confirm.yes') }).click();
    await member.waitFor({ state: 'detached' });
    expect(natives).toEqual([]);
  });
});

describe('the import of products', () => {
  it('has one button to open it, tells what it will leave out and what it will make, and makes only the new ones', async () => {
    await open(owner, 'products');
    expect(await owner.getByRole('button', { name: ar('import.open'), exact: true }).count()).toBe(1);
    await owner.getByRole('button', { name: ar('import.open'), exact: true }).click();
    const header = 'handle,status,title_ar,title_en,variant_ar,variant_en,sku,currency,price,compare_at,available';
    const csv = [header, 'box-1,archived,,Box 1,,,,SAR,,,', 'fresh-idea,draft,فكرة,Fresh idea,,,,SAR,,,', 'fresh-priced,draft,جديد,Fresh priced,,,,SAR,12.50,,'].join('\r\n');
    await owner.locator('#import-file').setInputFiles({ name: 'products.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await owner.getByRole('button', { name: ar('import.preview') }).click();
    await owner.getByText(ar('import.clean')).waitFor();
    const skipped = owner.getByRole('table', { name: ar('import.skipped.table') });
    expect(await skipped.innerText()).toContain('box-1');
    expect(await owner.locator('main').innerText()).not.toContain(ar('import.err.price_required'));
    expect(await owner.locator('main').innerText()).not.toContain(ar('import.err.handle_exists'));
    await owner.getByRole('button', { name: ar('import.apply') }).click();
    await owner.getByRole('row', { name: /Fresh idea|فكرة/u }).waitFor();
    const all = ITEMS.parse(await ownerCall('GET', '/catalog/products?limit=50'));
    expect(all.items.map((p) => p.handle).toSorted((a, b) => a.localeCompare(b))).toEqual(['box-1', 'box-2', 'fresh-idea', 'fresh-priced']);
  });
});

describe('the look of the plan bars and the fields', () => {
  it('colours a plan bar by how full it is: green with room, amber from 80%, red only at the limit', async () => {
    const limits = { orders: 100, stores: 2, products: 100, staff: 3, aiMonthlyMicroUsd: null, storageBytes: null };
    const overview = {
      plan: { code: 'starter', nameAr: 'الأساسية', nameEn: 'Starter', limits },
      usage: { orders: { used: 10, allowance: 100, overage: 0, cycleStart: '2030-01-01T00:00:00.000Z', cycleEnd: '2030-02-01T00:00:00.000Z', alerted: [] }, products: 85, staff: 3, stores: 1, storageBytes: 0 },
      ai: { usedMicroUsd: 0, limitMicroUsd: null, monthStart: '2030-01-01T00:00:00.000Z', monthEnd: '2030-02-01T00:00:00.000Z' },
      upgradeRequestedAt: null,
    };
    await owner.route(/\/v1\/stores\/[^/]+\/plan$/u, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(overview) }));
    await open(owner, 'plan');
    await owner.locator('progress').first().waitFor();
    const colour = (label: string): Promise<string> => owner.getByRole('progressbar', { name: label }).evaluate((bar) => getComputedStyle(bar).accentColor);
    expect(await colour(ar('plan.orders'))).toBe('rgb(0, 128, 43)');
    expect(await colour(ar('plan.stores'))).toBe('rgb(0, 128, 43)');
    expect(await colour(ar('plan.products'))).toBe('rgb(255, 215, 0)');
    expect(await colour(ar('plan.staff'))).toBe('rgb(168, 0, 28)');
    await owner.unroute(/\/v1\/stores\/[^/]+\/plan$/u);
  });

  it('draws the invitation e-mail field with an edge you can see, the same as the other fields', async () => {
    await open(owner, 'staff');
    // The contrast of the field's edge against the card it sits on, as drawn (WCAG 1.4.11 asks for 3:1).
    const edge = async (selector: string): Promise<number> =>
      owner.locator(selector).evaluate((input) => {
        const rgb = (css: string): number[] => (/rgba?\(([^)]+)\)/u.exec(css)?.[1] ?? '0,0,0').split(/[ ,/]+/u).filter(Boolean).slice(0, 3).map(Number);
        const light = (parts: number[]): number => parts.map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, k) => sum + c * (k === 0 ? 0.2126 : k === 1 ? 0.7152 : 0.0722), 0);
        const style = getComputedStyle(input);
        if (style.borderTopWidth === '0px' || style.borderTopStyle === 'none') return 0;
        const x = light(rgb(style.borderTopColor));
        const y = light(rgb(getComputedStyle(input.closest('.card') ?? document.body).backgroundColor));
        return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
      });
    expect(await edge('#invite-email')).toBeGreaterThanOrEqual(3);
    await open(owner, 'general');
    expect(await edge('main input[type="text"] >> nth=0')).toBeGreaterThanOrEqual(3);
  });
});

describe('the run', () => {
  it('had no script error', () => {
    expect(problems).toEqual([]);
  });
});
