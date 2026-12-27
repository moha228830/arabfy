// The developers screen (spec 18.12, KEY-12 and WHK-13) in real Chromium, in Arabic and in English: make a key and see its
// token once, revoke it; add a webhook address and see its secret once, send a test, read the log, rotate and delete.
// Run in the `browser` service.
// The functions handed to `evaluate` run in the page, so they cannot be lifted out of it.
// oxlint-disable unicorn/consistent-function-scoping
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const STORE = 'متجر المطورين';

let rig: PanelRig;
let browser: Browser;
let owner: Page;
let storeId = '';
const problems: string[] = [];

type Key = Parameters<typeof t>[1];

async function signUp(email: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (error) => problems.push(`${email} pageerror: ${error.message}`));
  await page.goto(`${rig.origin}/`);
  await page.click('#ld-signup');
  await page.waitForSelector('#auth:not(.hidden)');
  await page.fill('#email', email);
  await page.fill('#password', 'correct horse battery');
  await page.click('#auth-submit');
  await page.waitForSelector('#step-codes:not(.hidden)');
  await page.click('#codes-done');
  await page.waitForSelector('#hero-input');
  return page;
}

async function open(language: 'ar' | 'en'): Promise<void> {
  await owner.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await owner.goto(`${rig.origin}/panel/#/stores/${storeId}/developers`);
  await owner.reload();
  await owner.waitForSelector('main h1');
}

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  owner = await signUp('owner-developers@example.com');
  await owner.fill('#hero-input', STORE);
  await owner.click('#hero-send');
  await owner.waitForURL(/#\/p\//u);
  await owner.goto(`${rig.origin}/panel/`);
  await owner.getByRole('link', { name: STORE }).click();
  await owner.waitForURL(/#\/stores\/[^/]+$/u);
  storeId = /#\/stores\/([^/]+)/u.exec(owner.url())?.[1] ?? '';
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

describe.each(['ar', 'en'] as const)('the developers screen in %s', (lang) => {
  const say = (key: Key): string => t(lang, key);
  const button = (name: string) => owner.getByRole('button', { name, exact: true });

  it('is in the menu and reads in the language’s direction', async () => {
    await open(lang);
    expect(await owner.locator('html').getAttribute('dir')).toBe(lang === 'ar' ? 'rtl' : 'ltr');
    expect(await owner.locator('main h1').innerText()).toBe(say('dev.title'));
    expect(await owner.locator('nav.nav a[aria-current]').innerText()).toBe(say('nav.developers'));
  });

  it('makes a key, shows its token once, and revokes it', async () => {
    await open(lang);
    const name = `key-${lang}`;
    await owner.locator('#key-name').fill(name);
    await owner.locator('#scope-read_products').check();
    await button(say('dev.keys.create')).click();
    const token = await owner.locator('#new-token').inputValue();
    expect(token).toMatch(/^arf_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/u);
    const row = owner.locator(`table[aria-label="${say('dev.keys.table')}"] tbody tr`, { hasText: name });
    await row.waitFor();
    expect(await row.innerText()).toContain('read_products');
    expect(await row.innerText()).toContain(say('dev.never_used'));
    await button(say('dev.secret.close')).click();
    await open(lang);
    await owner.locator(`table[aria-label="${say('dev.keys.table')}"]`).waitFor();
    expect(await owner.content()).not.toContain(token.slice(21));
    await row.getByRole('button', { name: say('dev.revoke'), exact: true }).click();
    await owner.locator('[role="alertdialog"] button.primary').click();
    await expect.poll(() => row.innerText()).toContain(say('dev.revoked'));
  });

  it('adds an address, shows its secret once, tests it, reads the log, rotates and deletes', async () => {
    await open(lang);
    const url = `https://hooks.example.com/${lang}`;
    await owner.locator('#hook-url').fill(url);
    await owner.locator('#new-order\\.created').check();
    await button(say('dev.hooks.add')).click();
    const secret = await owner.locator('#new-secret').inputValue();
    expect(secret).toMatch(/^whsec_/u);
    const card = owner.locator(`article[aria-label="${url}"]`);
    await card.waitFor();
    await button(say('dev.secret.close')).click();

    await card.getByRole('button', { name: say('dev.hooks.test'), exact: true }).click();
    const logTable = card.locator(`table[aria-label="${say('dev.hooks.log')}"]`);
    await logTable.waitFor();
    await rig.deliver();
    await card.getByRole('button', { name: say('dev.hooks.log.refresh'), exact: true }).click();
    await expect.poll(() => logTable.innerText()).toContain(say('dev.status.succeeded'));
    await logTable.getByRole('button', { name: say('dev.log.resend'), exact: true }).click();
    await expect.poll(() => logTable.innerText()).toContain(say('dev.status.pending'));

    await card.getByRole('button', { name: say('dev.hooks.rotate'), exact: true }).click();
    await owner.locator('[role="alertdialog"] button.primary').click();
    const fresh = await card.locator('input[readonly]').inputValue();
    expect(fresh).toMatch(/^whsec_/u);
    expect(fresh).not.toBe(secret);

    await card.getByRole('button', { name: say('dev.hooks.disable'), exact: true }).click();
    await card.getByRole('button', { name: say('dev.hooks.enable'), exact: true }).click();
    await card.getByRole('button', { name: say('dev.hooks.edit'), exact: true }).click();
    await card.locator('input[id$="-product.changed"]').check();
    await card.getByRole('button', { name: say('dev.hooks.save'), exact: true }).click();
    await expect.poll(() => card.innerText()).toContain('order.created, product.changed');

    await card.getByRole('button', { name: say('dev.hooks.remove'), exact: true }).click();
    await owner.locator('[role="alertdialog"] button.primary').click();
    await expect.poll(() => card.count()).toBe(0);
    expect(await owner.locator('main').innerText()).toContain(say('dev.verify.title'));
    expect(problems).toEqual([]);
  });
});
