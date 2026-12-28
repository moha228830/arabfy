// The gift card, loyalty and affiliate screens (spec 18.14, GFT-14, LOY-12, AFF-10) in real Chromium, in Arabic and in
// English. Run in the `browser` service.
// The functions handed to `evaluate` run in the page, so they cannot be lifted out of it.
// oxlint-disable unicorn/consistent-function-scoping
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const STORE = 'متجر التسويق';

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

async function open(language: 'ar' | 'en', screen: string): Promise<void> {
  await owner.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await owner.goto(`${rig.origin}/panel/#/stores/${storeId}/${screen}`);
  await owner.reload();
  await owner.waitForSelector('main h1');
}

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  owner = await signUp('owner-marketing@example.com');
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

describe.each(['ar', 'en'] as const)('the marketing screens in %s', (lang) => {
  const say = (key: Key, gaps?: Parameters<typeof t>[2]): string => t(lang, key, gaps);
  const button = (name: string) => owner.getByRole('button', { name, exact: true });
  const field = (name: string) => owner.getByLabel(name, { exact: false }).first();

  it.each([
    ['gift-cards', 'gc.title', 'nav.gift_cards'],
    ['loyalty', 'lo.title', 'nav.loyalty'],
    ['affiliates', 'af.title', 'nav.affiliates'],
  ] as const)('%s is in the menu and reads in the language’s direction', async (screen, title, nav) => {
    await open(lang, screen);
    expect(await owner.locator('html').getAttribute('dir')).toBe(lang === 'ar' ? 'rtl' : 'ltr');
    expect(await owner.locator('main h1').innerText()).toBe(say(title));
    expect(await owner.locator('nav.nav a[aria-current]').innerText()).toBe(say(nav));
  });

  it('issues a gift card, shows its code once, lists its movements and disables it', async () => {
    await open(lang, 'gift-cards');
    await field(say('gc.value', { currency: 'SAR' })).fill(lang === 'ar' ? '75' : '80');
    await field(say('gc.note')).fill(`note-${lang}`);
    await button(say('gc.issue')).click();
    const code = await owner.locator('#gift-code').inputValue();
    expect(code).toMatch(/^([2-9A-Z]{4}-){3}[2-9A-Z]{4}$/u);
    const last4 = code.slice(-4);
    const row = owner.locator(`table[aria-label="${say('gc.table')}"] tbody tr`, { hasText: last4 });
    await row.waitFor();
    await open(lang, 'gift-cards');
    await row.waitFor();
    expect(await owner.content()).not.toContain(code);
    await row.getByRole('button', { name: say('gc.open'), exact: true }).click();
    await expect.poll(() => owner.locator(`section[aria-label="${say('gc.entries', { digits: last4 })}"]`).innerText()).toContain(say('gc.entry.issue'));
    expect(await owner.locator('main').innerText()).toContain(say('gc.entries', { digits: last4 }));
    expect(await owner.locator('main').innerText()).not.toContain('{');
    await row.getByRole('button', { name: say('gc.disable'), exact: true }).click();
    await owner.locator('[role="alertdialog"] button.primary').click();
    await expect.poll(() => row.innerText()).toContain(say('gc.status.disabled'));
  });

  it('saves the loyalty programme and keeps it', async () => {
    await open(lang, 'loyalty');
    await owner.getByRole('checkbox', { name: say('lo.enabled') }).check();
    await field(say('lo.min')).fill(lang === 'ar' ? '10' : '20');
    await button(say('lo.save')).click();
    await owner.getByText(say('lo.saved')).waitFor();
    await open(lang, 'loyalty');
    expect(await field(say('lo.min')).inputValue()).toBe(lang === 'ar' ? '10' : '20');
    expect(await owner.getByRole('checkbox', { name: say('lo.enabled') }).isChecked()).toBe(true);
  });

  it('adds an affiliate, edits them, shows the statement and the page link, and deletes them', async () => {
    await open(lang, 'affiliates');
    const name = `partner-${lang}`;
    await field(say('af.name')).fill(name);
    await field(say('af.rate')).fill('10');
    await field(say('af.code')).fill(`code-${lang}`);
    await button(say('af.save')).click();
    const row = owner.locator(`table[aria-label="${say('af.table')}"] tbody tr`, { hasText: name });
    await row.waitFor();
    expect(await row.innerText()).toContain(`?ref=code-${lang}`);
    await row.getByRole('button', { name: say('af.edit'), exact: true }).click();
    await owner.locator(`form[aria-label="${say('af.editing', { name })}"]`).waitFor();
    await field(say('af.rate')).fill('12.5');
    await button(say('af.save')).click();
    await expect.poll(() => row.innerText()).toContain('12.5');
    await row.getByRole('button', { name: say('af.statement'), exact: true }).click();
    const statement = owner.locator(`section[aria-label="${say('af.of', { name })}"]`);
    await statement.waitFor();
    expect(await statement.innerText()).toContain(say('af.lines.empty'));
    await button(say('af.page.make')).click();
    expect(await owner.locator('#affiliate-page').inputValue()).toContain('/partner/');
    await button(say('af.page.revoke')).click();
    await expect.poll(() => owner.locator('#affiliate-page').count()).toBe(0);
    await row.getByRole('button', { name: say('af.remove'), exact: true }).click();
    await owner.locator('[role="alertdialog"] button.primary').click();
    await expect.poll(() => row.count()).toBe(0);
    expect(problems).toEqual([]);
  });
});
