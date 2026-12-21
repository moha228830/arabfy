// The admin console drawn in real Chromium over the real program (UI-9, SEC-12, SEC-13): an admin signs in with a
// password and a TOTP code, finds a merchant's store, approves it, suspends it with a reason and puts it back,
// then enters it with a reason and a fresh code. The merchant's panel (opened by the entry) draws the visible
// entry band; once the 30 minutes have gone the band is gone and the entry token is refused; the merchant's own
// "admin access" list shows the entry without naming the admin. Run in the `browser` service.
//
// The time of the entry is moved in the database (the entry's start and end are shifted back 31 minutes), the
// program's clock being the system's own: the program under test reads exactly the rows a real wait would leave.
import { randomUUID } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../apps/admin/src/i18n.ts';
import { t as panelT } from '../../apps/panel/src/lib/i18n.ts';
import { codeOfStep, stepOf } from '../../src/modules/admin/domain/totp.ts';
import { createArgon2Hasher } from '../../src/modules/identity/infra/argon2-hasher.ts';
import { bootArabfy, type Arabfy } from '../e2e/boot.ts';
import { PASSWORD, seedMerchant, watch, type Seeded } from '../ui/m7-seed.ts';

const ADMIN_EMAIL = 'console-admin@example.com';
const REASON = 'فحص مشكلة في إعدادات الدفع بطلب من التاجر';
const SUSPEND_REASON = 'مخالفة سياسة المحتوى المسموح';

let arabfy: Arabfy;
let browser: Browser;
let merchant: Seeded;
let adminContext: BrowserContext;
let admin: Page;
let secret = '';
const problems: string[] = [];
/** What one step hands to a later one. */
const entry: { panel: Page | undefined; token: string } = { panel: undefined, token: '' };

const ar = (key: Parameters<typeof t>[1], gaps?: Record<string, string | number>): string => t('ar', key, gaps);
const adminOrigin = (): string => `http://admin.arabfy.localhost:${String(arabfy.port)}`;

/** The front maps `__Host-` cookies to a name a plain-http page may keep; the console reads the real name. */
const COOKIE_SHIM = `(() => {
  const own = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  Object.defineProperty(document, 'cookie', {
    configurable: true,
    get() { return own.get.call(document).replaceAll('hostcookie-', '__Host-'); },
    set(v) { own.set.call(document, v); },
  });
})();`;

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  merchant = await seedMerchant(arabfy, browser, 'console-merchant@example.com', problems, false, false);
  const hash = await createArgon2Hasher({ memoryKiB: 16, passes: 2, parallelism: 1 }).hash(PASSWORD);
  await arabfy.admin.query('INSERT INTO accounts (id, email, password_hash, email_confirmed_at, is_platform_admin, created_at) VALUES ($1, $2, $3, now(), true, now())', [randomUUID(), ADMIN_EMAIL, hash]);
  adminContext = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  await adminContext.addInitScript(COOKIE_SHIM);
  admin = await adminContext.newPage();
  watch(admin, 'admin', problems);
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

describe('the admin console', () => {
  it('refuses the console to the platform host and to a store host', async () => {
    const other = await adminContext.newPage();
    const platform = await other.goto(`${arabfy.origin}/admin/`);
    expect(platform?.status()).toBe(404);
    // The store here waits for review, so its host answers "not available" (503); an approved store's host
    // answers 404. Either way the console is not there: no sign-in form, nothing of the admin app.
    const shop = await other.goto(`${merchant.storeOrigin}/admin/`);
    expect([404, 503]).toContain(shop?.status());
    expect(await other.locator('form input[type="password"]').count()).toBe(0);
    expect(await shop?.text()).not.toContain('/admin/assets/');
    await other.close();
  });

  it('signs in with the password and then a code, shows the recovery codes once, and opens the console', async () => {
    await admin.goto(`${adminOrigin()}/admin/`);
    await admin.getByRole('heading', { name: ar('login.title') }).waitFor();
    await admin.getByLabel(ar('login.email')).fill(ADMIN_EMAIL);
    await admin.getByLabel(ar('login.password')).fill(PASSWORD);
    await admin.getByRole('button', { name: ar('login.continue') }).click();
    await admin.getByText(ar('login.enrol')).waitFor();
    secret = (await admin.locator('code[dir="ltr"]').first().innerText()).trim();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/u);
    await admin.getByLabel(ar('login.code')).fill(codeOfStep(secret, stepOf(new Date())));
    await admin.getByRole('button', { name: ar('login.continue') }).click();
    await admin.getByRole('heading', { name: ar('login.codes.title') }).waitFor();
    expect(await admin.locator('.codes li').count()).toBeGreaterThanOrEqual(8);
    await admin.getByRole('button', { name: ar('login.codes.done') }).click();
    await admin.getByRole('heading', { name: ar('stores.title') }).waitFor();
  });

  it('lists the merchant’s store as waiting for review and approves it', async () => {
    await admin.getByRole('searchbox', { name: ar('search') }).fill(merchant.subdomain);
    await admin.getByRole('button', { name: ar('search'), exact: true }).click();
    const row = admin.getByRole('row').filter({ hasText: merchant.subdomain });
    await row.waitFor();
    expect(await row.innerText()).toContain(ar('status.pending_review'));
    await row.getByRole('link', { name: ar('stores.open') }).click();
    await admin.getByRole('button', { name: ar('store.approve') }).click();
    await admin.getByRole('button', { name: ar('store.suspend'), exact: true }).waitFor();
    await expect.poll(async () => (await arabfy.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [merchant.storeId])).rows[0]?.status).toBe('active');
  });

  it('suspends the store with a reason (a button stays off until there is one) and reinstates it', async () => {
    const suspend = admin.getByRole('button', { name: ar('store.suspend'), exact: true });
    expect(await suspend.isDisabled()).toBe(true);
    await admin.getByLabel(ar('store.suspend.reason')).fill(SUSPEND_REASON);
    await suspend.click();
    await admin.getByRole('button', { name: ar('store.reinstate') }).waitFor();
    expect(await admin.locator('main').innerText()).toContain(SUSPEND_REASON);
    const row = await arabfy.admin.query<{ status: string }>('SELECT status FROM stores WHERE id = $1', [merchant.storeId]);
    expect(row.rows[0]?.status).toBe('suspended');
    await admin.getByRole('button', { name: ar('store.reinstate') }).click();
    await admin.getByRole('button', { name: ar('store.suspend'), exact: true }).waitFor();
  });

  it('refuses an entry with a wrong code, then enters with a reason and a fresh code and opens the panel', async () => {
    const reason = admin.getByLabel(ar('store.enter.reason'));
    const code = admin.getByLabel(ar('store.enter.code'));
    const go = admin.getByRole('button', { name: ar('store.enter.go') });
    await reason.fill(REASON);
    await code.fill('000000');
    await go.click();
    await admin.locator('[role="alert"]').first().waitFor();
    expect(await admin.getByText(ar('store.enter.go')).count()).toBeGreaterThan(0);
    const entries = await arabfy.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM admin_impersonations WHERE store_id = $1', [merchant.storeId]);
    expect(entries.rows[0]?.n).toBe('0');

    await code.fill(codeOfStep(secret, stepOf(new Date()) + 1));
    const [panel] = await Promise.all([adminContext.waitForEvent('page'), go.click()]);
    watch(panel, 'entry-panel', problems);
    await panel.waitForLoadState();
    await panel.locator('.entry-banner[data-entry="live"]').waitFor();
    expect(await panel.locator('.entry-banner').innerText()).toContain(panelT('ar', 'entry.banner'));
    expect(panel.url()).not.toContain('imp_');
    entry.panel = panel;
    entry.token = await panel.evaluate(() => sessionStorage.getItem('arabfy.entry') ?? '');
    expect(entry.token).toMatch(/^imp_/u);
  });

  it('shows the owner the entry in their own list: when and why, and no admin', async () => {
    await merchant.page.goto(`${arabfy.origin}/panel/#/stores/${merchant.storeId}/admin-access`);
    await merchant.page.reload();
    const row = merchant.page.getByRole('row').filter({ hasText: REASON });
    await row.waitFor();
    expect(await row.innerText()).toContain(panelT('ar', 'access.live'));
    expect(await merchant.page.locator('main').innerText()).not.toContain(ADMIN_EMAIL);
  });

  it('after 30 minutes the band is gone and the entry token is refused', async () => {
    await arabfy.admin.query("UPDATE admin_impersonations SET started_at = started_at - interval '31 minutes', expires_at = expires_at - interval '31 minutes' WHERE store_id = $1", [merchant.storeId]);
    const panel = entry.panel;
    if (panel === undefined) throw new Error('the entry opened no panel');
    const answer = await panel.evaluate(async ([token, storeId]) => (await fetch(`/v1/stores/${String(storeId)}/plan`, { headers: { authorization: `Bearer ${String(token)}` } })).status, [entry.token, merchant.storeId]);
    expect(answer).toBe(401);
    await panel.reload();
    await panel.locator('.entry-banner[data-entry="live"]').waitFor({ state: 'detached' });
    expect(await panel.locator('.entry-banner[data-entry="live"]').count()).toBe(0);
    expect(await panel.evaluate(() => sessionStorage.getItem('arabfy.entry'))).toBeNull();
  });

  it('keeps the entry in the owner’s list, now as ended', async () => {
    await merchant.page.reload();
    const row = merchant.page.getByRole('row').filter({ hasText: REASON });
    await row.waitFor();
    expect(await row.innerText()).toContain(panelT('ar', 'access.ended'));
  });

  it('draws every section in both languages at 390 and 1440 with no horizontal scroll', async () => {
    for (const lang of ['ar', 'en'] as const) {
      for (const width of [390, 1440]) {
        await admin.setViewportSize({ width, height: 900 });
        await admin.evaluate((l) => localStorage.setItem('arabfy.adminLanguage', l), lang);
        for (const section of ['stores', 'requests', 'allowlist', 'jobs', 'audit', 'health', `stores/${merchant.storeId}`]) {
          await admin.goto(`${adminOrigin()}/admin/#/${section}`);
          await admin.reload();
          await admin.locator('main h1').first().waitFor();
          expect(await admin.evaluate(() => document.documentElement.dir)).toBe(lang === 'ar' ? 'rtl' : 'ltr');
          const widths = await admin.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth }));
          expect(widths.page, `${lang} ${String(width)} ${section}: page ${String(widths.page)} > window ${String(widths.window)}`).toBeLessThanOrEqual(widths.window);
          expect(await admin.locator('[role="alert"]').count(), `${lang} ${String(width)} ${section} shows an error`).toBe(0);
        }
      }
    }
    await admin.setViewportSize({ width: 1280, height: 900 });
    await admin.evaluate(() => localStorage.setItem('arabfy.adminLanguage', 'ar'));
    await admin.goto(`${adminOrigin()}/admin/#/stores`);
    await admin.reload();
  });

  it('signs the admin out, and the console then asks for the password again', async () => {
    await admin.getByRole('button', { name: ar('signout') }).click();
    await admin.getByRole('heading', { name: ar('login.title') }).waitFor();
  });

  it('had no script error and no server error anywhere', () => {
    expect(problems).toEqual([]);
  });
});
