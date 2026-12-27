// Roles, two-step sign-in and the activity log in the panel (spec 18.13, ROL-5, MFA-6, ACT-6, and the sign-in page of
// MFA-5), in real Chromium over the panel rig, in Arabic and English. Run in the `browser` service.
// The functions handed to `evaluate` run in the page, so they cannot be lifted out of it.
// oxlint-disable unicorn/consistent-function-scoping
import { chromium, type Browser, type Page } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t } from '../../apps/panel/src/lib/i18n.ts';
import { totpCode } from '../../src/kernel/totp.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const PASSWORD = 'correct horse battery';
const STORE = 'متجر الأدوار';
const OWNER_EMAIL = 'owner-team@example.com';
const MEMBER_EMAIL = 'member-team@example.com';

let rig: PanelRig;
let browser: Browser;
let owner: Page;
let member: Page;
let storeId = '';
let memberId = '';
const problems: string[] = [];
const recovery: string[] = [];
const ar = (key: Parameters<typeof t>[1], gaps?: Readonly<Record<string, string | number>>): string => t('ar', key, gaps);
const en = (key: Parameters<typeof t>[1], gaps?: Readonly<Record<string, string | number>>): string => t('en', key, gaps);

async function signUp(email: string): Promise<Page> {
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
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

async function open(page: Page, hash: string, language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#${hash}`);
  await page.reload();
  await page.waitForSelector('main h1');
}
const store = (area: string): string => `/stores/${storeId}/${area}`;

/** Turns two-step sign-in on from the account screen, reading the secret the way a person would. */
async function enrol(page: Page, language: 'ar' | 'en'): Promise<readonly string[]> {
  const tr = language === 'ar' ? ar : en;
  await open(page, '/account/security', language);
  await page.getByLabel(tr('mfa.password')).fill(PASSWORD);
  await page.getByRole('button', { name: tr('mfa.start') }).click();
  const picture = page.getByRole('img', { name: tr('mfa.qr') });
  await picture.waitFor();
  expect(await picture.evaluate((img) => (img instanceof HTMLImageElement ? img.naturalWidth : 0))).toBeGreaterThan(0);
  const secret = (await page.locator('main code').first().innerText()).trim();
  await page.getByLabel(tr('mfa.code')).fill(totpCode(secret, new Date()));
  await page.getByRole('button', { name: tr('mfa.confirm') }).click();
  await page.locator('[data-recovery-codes] code').first().waitFor();
  const codes = await page.locator('[data-recovery-codes] code').allInnerTexts();
  expect(codes).toHaveLength(10);
  await page.getByRole('button', { name: tr('mfa.codes.done') }).click();
  await page.getByText(tr('mfa.status.on', { count: 10 })).waitFor();
  expect(await page.locator('main').innerText()).not.toContain(secret);
  return codes;
}

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  owner = await signUp(OWNER_EMAIL);
  await owner.fill('#hero-input', STORE);
  await owner.click('#hero-send');
  await owner.waitForURL(/#\/p\//u);
  await owner.goto(`${rig.origin}/panel/`);
  await owner.getByRole('link', { name: STORE }).click();
  await owner.waitForURL(/#\/stores\/[^/]+$/u);
  storeId = /#\/stores\/([^/]+)/u.exec(owner.url())?.[1] ?? '';

  member = await signUp(MEMBER_EMAIL);
  const accountText = await member.evaluate(async () => (await fetch('/v1/account', { headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}` } })).text());
  memberId = z.object({ accountId: z.string() }).parse(JSON.parse(accountText)).accountId;
  const added = await owner.evaluate(
    async ([id, account]) => (await fetch(`/v1/stores/${id}/members`, { method: 'POST', headers: { authorization: `Bearer ${localStorage.getItem('nobel.session') ?? ''}`, 'content-type': 'application/json' }, body: JSON.stringify({ accountId: account, groups: [] }) })).status,
    [storeId, memberId] as const,
  );
  expect(added).toBe(201);
}, 180_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

describe('the roles screen', () => {
  it('creates, edits and deletes a role, and gives it to a member and an invitation (ROL-5)', async () => {
    await open(owner, store('staff'));
    await owner.getByRole('button', { name: ar('roles.new') }).click();
    const form = owner.getByRole('form', { name: ar('roles.new') });
    await form.getByLabel(ar('roles.name')).fill('أمين المخزون');
    await form.getByRole('group', { name: ar('roles.resource.inventory') }).getByLabel(ar('roles.write')).check();
    // Changing includes viewing, shown ticked and locked.
    expect(await form.getByRole('group', { name: ar('roles.resource.inventory') }).getByLabel(ar('roles.read')).isDisabled()).toBe(true);
    await form.getByRole('button', { name: ar('roles.create') }).click();
    const table = owner.getByRole('table', { name: ar('roles.table') });
    await table.getByRole('row', { name: /أمين المخزون/u }).waitFor();
    expect(await table.innerText()).toContain(ar('roles.resource.inventory'));

    // The invitation form and the member's editor both offer it.
    await owner.getByRole('checkbox', { name: 'أمين المخزون' }).check();
    await owner.getByLabel(ar('staff.invite.email')).fill('later-team@example.com');
    await owner.getByRole('button', { name: ar('staff.invite.send') }).click();
    await owner.getByRole('row', { name: /later-team@example\.com/u }).getByText('أمين المخزون').waitFor();
    const row = owner.getByRole('row', { name: /member-team@example\.com/u });
    await row.getByRole('button', { name: ar('staff.edit') }).click();
    await row.getByRole('checkbox', { name: 'أمين المخزون' }).check();
    await row.getByRole('button', { name: ar('staff.edit.save') }).click();
    await row.getByText('أمين المخزون').waitFor();

    // Held, so it is not deleted, and the refusal is said.
    await table.getByRole('button', { name: ar('roles.delete') }).click();
    await owner.getByRole('alertdialog').getByRole('button', { name: ar('confirm.yes') }).click();
    await owner.locator('[role="alert"]', { hasText: 'لا يُحذف دور' }).waitFor();

    await table.getByRole('button', { name: ar('roles.edit') }).click();
    const edit = owner.getByRole('form', { name: 'أمين المخزون' });
    await edit.getByLabel(ar('roles.name')).fill('مسؤول المخزون');
    await edit.getByRole('button', { name: ar('roles.save') }).click();
    await table.getByRole('row', { name: /مسؤول المخزون/u }).waitFor();

    await open(owner, store('staff'), 'en');
    await owner.getByRole('heading', { name: en('roles.title') }).waitFor();
    expect(await owner.getByRole('table', { name: en('roles.table') }).innerText()).toContain('Inventory: Change');
    // Freed from the invitation and the member, it can go.
    await owner.getByRole('row', { name: /later-team@example\.com/u }).getByRole('button', { name: en('staff.revoke') }).click();
    await owner.getByRole('alertdialog').getByRole('button', { name: en('confirm.yes') }).click();
    await owner.getByText('later-team@example.com').waitFor({ state: 'detached' });
    const again = owner.getByRole('row', { name: /member-team@example\.com/u });
    await again.getByRole('button', { name: en('staff.edit') }).click();
    await again.getByRole('checkbox', { name: 'مسؤول المخزون' }).uncheck();
    await again.getByRole('button', { name: en('staff.edit.save') }).click();
    await again.getByText(en('staff.nogroup')).waitFor();
    await owner.getByRole('table', { name: en('roles.table') }).getByRole('button', { name: en('roles.delete') }).click();
    await owner.getByRole('alertdialog').getByRole('button', { name: en('confirm.yes') }).click();
    await owner.getByText(en('roles.empty')).waitFor();
  });
});

describe('two-step sign-in', () => {
  it('is set up with the QR and the secret, shows the recovery codes once, and locks a store that requires it (MFA-6)', async () => {
    // The owner asks for it only after setting it up.
    await open(owner, store('staff'));
    await owner.getByLabel(ar('team.mfa.require')).click();
    await owner.locator('[role="alert"]').first().waitFor();
    await enrol(owner, 'ar');
    await open(owner, store('staff'));
    await owner.getByLabel(ar('team.mfa.require')).click();
    await owner.getByText(ar('team.mfa.saved')).waitFor();
    await expect.poll(() => owner.getByLabel(ar('team.mfa.require')).isChecked()).toBe(true);
    expect(await owner.getByRole('row', { name: /owner-team@example\.com/u }).innerText()).toContain(ar('team.mfa.on'));
    expect(await owner.getByRole('row', { name: /member-team@example\.com/u }).innerText()).toContain(ar('team.mfa.off'));

    for (const [language, tr] of [['ar', ar], ['en', en]] as const) {
      await open(member, `/stores/${storeId}`, language);
      await member.getByRole('heading', { name: tr('lock.title') }).waitFor();
      expect(await member.locator('nav.nav a').count()).toBe(0);
      expect(await member.getByRole('link', { name: tr('lock.link') }).getAttribute('href')).toBe('#/account/security');
    }
    await member.getByRole('link', { name: en('lock.link') }).click();
    recovery.push(...(await enrol(member, 'en')));
    await open(member, `/stores/${storeId}`, 'en');
    expect(await member.getByRole('heading', { name: en('lock.title') }).count()).toBe(0);
  });

  it('asks for the code on the sign-in page and takes a recovery code (MFA-5)', async () => {
    const page = await (await browser.newContext({ locale: 'ar' })).newPage();
    page.setDefaultTimeout(10_000);
    page.on('pageerror', (error) => problems.push(`sign-in pageerror: ${error.message}`));
    await page.goto(`${rig.origin}/`);
    await page.click('#ld-login');
    await page.waitForSelector('#auth:not(.hidden)');
    await page.fill('#email', MEMBER_EMAIL);
    await page.fill('#password', PASSWORD);
    expect(await page.locator('#mfa-code').isVisible()).toBe(false);
    await page.click('#auth-submit');
    await page.locator('#mfa-code').waitFor({ state: 'visible' });
    await page.fill('#mfa-code', recovery[0] ?? '');
    await page.click('#auth-submit');
    await page.waitForSelector('#hero-input');
  });
});

describe('the activity log screen', () => {
  it('lists who did what with the outcome, filtered, in Arabic and English (ACT-6)', async () => {
    for (const [language, tr] of [['ar', ar], ['en', en]] as const) {
      await open(owner, store('activity'), language);
      const table = owner.getByRole('table', { name: tr('activity.table') });
      await table.waitFor();
      const text = await table.innerText();
      expect(text).toContain(OWNER_EMAIL);
      expect(text).toContain(language === 'ar' ? 'أُنشئ دور' : 'A role was created');
      expect(text).toContain(tr('activity.outcome.ok'));

      await owner.getByLabel(tr('activity.category')).selectOption('team');
      await owner.getByRole('button', { name: tr('activity.apply') }).click();
      await table.getByText(language === 'ar' ? 'صار التحقق بخطوتين إلزاميًا' : 'Two-step sign-in was made required').waitFor();
      await owner.getByLabel(tr('activity.outcome')).selectOption('failed');
      await owner.getByRole('button', { name: tr('activity.apply') }).click();
      // Turning the requirement on before having it was refused: that write is in the log as failed.
      await table.getByText(language === 'ar' ? 'تغيير إلزام التحقق بخطوتين' : 'Change the two-step requirement').waitFor();
      await table.getByText(tr('activity.outcome.failed')).first().waitFor();
    }
    expect(await owner.evaluate(() => document.documentElement.dir)).toBe('ltr');
  });
});

describe('the run', () => {
  it('had no script error', () => {
    expect(problems).toEqual([]);
  });
});
