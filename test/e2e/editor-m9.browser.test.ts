// M9: the editor and the home, from the page's own box, over a real server and the FAKE engine (nothing is paid).
//   the balance card tells the plan's monthly credit and what is left, with no top-up (audit 7);
//   «أوقف البناء» leaves a stopped state with «أكمِل البناء» and no spinner, and the button resumes (17);
//   the version list lists what the builds made and going back to one works (editor rows of the audit);
//   «نشر» is one confirmation with the store's address and «انشر» (16).
// Run in the `browser` service.
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeBuildEngine, type FakeStep } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';
import { pick, startStudioRig, type Merchant, type StudioRig } from '../ui/studio-rig.ts';

let rig: StudioRig;
let browser: Browser;
let page: Page;
let merchant: Merchant;
const problems: string[] = [];
const nativeDialogs: string[] = [];

const THEME_CSS = (marker: string): string => `/* ${marker} */\nbody { margin: 0; font-family: sans-serif; }\n`;

/** The first request is slow (the test stops it); the platform's own «carry on» and every other request write their look and end. */
const engine = createFakeBuildEngine((input): readonly FakeStep[] => {
  if (input.instructions.includes('ببطء') && !input.instructions.includes('أكمِل بناء المتجر')) {
    return [{ do: 'say', text: 'أعمل ببطء' }, { do: 'wait', ms: 60_000 }, { do: 'finish', summary: 'لن يصل' }];
  }
  const marker = input.instructions.includes('غيّر') ? 'm9-edit' : 'm9-first';
  return [{ do: 'say', text: 'أكتب التصميم' }, { do: 'write', path: 'assets/theme.css', content: THEME_CSS(marker) }, { do: 'finish', summary: 'انتهيت' }];
});

beforeAll(async () => {
  rig = await startStudioRig({ engine });
  merchant = await rig.merchant('m9-editor@example.com');
  await rig.api(merchant, 'GET', '/api/me');
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1360, height: 900 } });
  await context.addInitScript((token) => {
    if (window.top === window) localStorage.setItem('nobel.session', token);
  }, merchant.token);
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  // A native dialog is a defect (audit 14): it is recorded, accepted so a run does not hang, and the version test fails on it.
  page.on('dialog', (dialog) => {
    nativeDialogs.push(dialog.message());
    void dialog.accept();
  });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await rig?.close();
});

const stateOf = async (): Promise<unknown> => (await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/state`)).body;
const versionsOf = async (): Promise<readonly unknown[]> => {
  const list = pick((await rig.api(merchant, 'GET', `/api/projects/${merchant.projectId}/versions`)).body, 'versions');
  return Array.isArray(list) ? (list as unknown[]) : [];
};

/** A new draft without a build: going back to the first version saves it as the newest one. */
async function newDraft(): Promise<void> {
  const rows = await versionsOf();
  const first = rows.at(-1);
  const response = await rig.api(merchant, 'POST', `/api/projects/${merchant.projectId}/revert`, { versionId: pick(first, 'id') });
  expect(response.status).toBe(200);
  await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 30_000 }).toBe('stale');
}

async function openAndPublish(language: 'ar' | 'en'): Promise<string> {
  await page.evaluate((chosen) => {
    if (chosen === 'en') localStorage.setItem('nobel.uiLanguage', 'en');
    else localStorage.removeItem('nobel.uiLanguage');
  }, language);
  await page.goto(`${rig.origin}/#/p/${merchant.projectId}`);
  await page.reload();
  await page.waitForSelector('#publish-btn');
  await page.click('#publish-btn');
  const dialog = page.locator('#modal-sheet');
  await dialog.waitFor();
  await dialog.getByRole('button', { name: language === 'en' ? 'Publish' : 'انشر', exact: true }).click();
  await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 30_000 }).toBe('live');
  await expect.poll(async () => ((await dialog.locator('h2').textContent()) ?? '').length, { timeout: 15_000 }).toBeGreaterThan(0);
  await expect.poll(async () => (await dialog.getByRole('button').allTextContents()).length, { timeout: 15_000 }).toBe(1);
  return (await dialog.textContent()) ?? '';
}

/** What the sheet draws, line by line (visible text, with its button), after the published sentence is up. */
async function drawnSheet(): Promise<{ lines: string[]; buttons: string[] }> {
  const dialog = page.locator('#modal-sheet');
  const lines = ((await dialog.innerText()) ?? '').split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return { lines, buttons: (await dialog.getByRole('button').allInnerTexts()).map((text) => text.trim()) };
}
const ARABIC = /[\u0600-\u06FF]/u;

describe('the home’s balance card (audit 7)', () => {
  it('tells the plan’s monthly credit and what is left of it, and offers no top-up', async () => {
    await page.goto(`${rig.origin}/`);
    await page.waitForSelector('#balance-card:not(.hidden)');
    const amount = (await page.textContent('#balance-amount')) ?? '';
    expect(amount, 'what is left and the monthly credit of the plan (about five dollars)').toMatch(/5\.00/u);
    expect(amount).toContain('/');
    expect(await page.locator('#balance-plus').isVisible(), 'the top-up «+»').toBe(false);
    const said = `${(await page.getAttribute('#balance-topup', 'title')) ?? ''} ${(await page.getAttribute('#balance-topup', 'aria-label')) ?? ''}`;
    expect(said).not.toContain('يكفي لبناء');
    expect(said).not.toContain('شحن');
    expect(said).not.toContain('اضغط للشحن');
  });

  it('fits a phone’s width', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector('#balance-card:not(.hidden)');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, 'the page grew wider than the screen').toBeLessThanOrEqual(0);
    const box = await page.locator('#balance-card').boundingBox();
    expect((box?.x ?? -1) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1360, height: 900 });
  });
});

describe('stopping the first build (audit 17)', () => {
  it('leaves a stopped state with «أكمِل البناء», and the preview wait stops turning', async () => {
    await page.goto(`${rig.origin}/#/p/${merchant.projectId}`);
    await page.waitForSelector('#input');
    await page.fill('#input', 'ابنِ لي متجرًا ببطء');
    await page.click('#send');
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: true });
    await page.click('#live-stop');
    await page.locator('#modal-sheet').getByRole('button', { name: 'أوقِف البناء' }).click();
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: false });
    expect(pick(await stateOf(), 'resume')).toMatchObject({ allowed: true });
    const resume = page.getByRole('button', { name: 'أكمِل البناء' }).first();
    await expect.poll(() => resume.isEnabled(), { timeout: 15_000 }).toBe(true);
    expect(await page.locator('#stage .stage-wait .busy-ring').first().isVisible().catch(() => false), 'the ring still turning').toBe(false);
    expect((await page.locator('#stage').textContent()) ?? '').not.toContain('يُحمَّل مشروعك');
    // The elapsed clock above the band is a number of minutes and seconds, not «ليس رقمًا» (NaN) from a stop that had no time.
    const clock = page.locator('#live-elapsed');
    await expect.poll(async () => (await clock.textContent()) ?? '', { timeout: 15_000 }).toMatch(/\S/u);
    const said = (await clock.textContent()) ?? '';
    expect(said, 'the clock after a stop').not.toMatch(/ليس رقم|NaN/u);
    expect(said).toMatch(/[0-9٠-٩]/u);
  });

  it('«أكمِل البناء» carries the build on to a version', async () => {
    await page.getByRole('button', { name: 'أكمِل البناء' }).first().click();
    await expect.poll(async () => (await versionsOf()).length, { timeout: 60_000 }).toBe(1);
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: false });
    expect(pick(await stateOf(), 'resume')).toMatchObject({ allowed: false });
  });
});

describe('the version list and the way back', () => {
  it('lists a version for each build, and going back to one asks in the page’s own dialog, never the browser’s', async () => {
    await page.fill('#input', 'غيّر اللون');
    await page.click('#send');
    await expect.poll(async () => (await versionsOf()).length, { timeout: 60_000 }).toBe(2);
    await expect.poll(async () => pick(await stateOf(), 'status'), { timeout: 30_000 }).toEqual({ busy: false });
    await page.click('#history-btn');
    const rows = page.locator('#modal-sheet .list button');
    await expect.poll(() => rows.count(), { timeout: 15_000 }).toBe(2);
    // Declining leaves everything as it was, and the list is back.
    await rows.last().click();
    const sheet = page.locator('#modal-sheet');
    const decline = sheet.getByRole('button', { name: 'ألغِ', exact: true });
    await decline.waitFor();
    expect(await sheet.textContent(), 'the dialog says what going back does').toContain('ستُنشأ نسخة جديدة');
    await decline.click();
    await expect.poll(() => rows.count(), { timeout: 15_000 }).toBe(2);
    expect((await versionsOf()).length).toBe(2);
    // Accepting makes the new version.
    await rows.last().click();
    await sheet.getByRole('button', { name: 'ارجع إلى هذه النسخة', exact: true }).click();
    await expect.poll(async () => (await versionsOf()).length, { timeout: 30_000 }).toBe(3);
    expect(nativeDialogs, 'the browser’s own confirm() was never used').toEqual([]);
  });
});

describe('publishing is one confirmation (audit 16)', () => {
  it('shows the store’s address with «انشر», and one press makes the draft live', async () => {
    await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 30_000 }).toBe('stale');
    await page.click('#publish-btn');
    const dialog = page.locator('#modal-sheet');
    await dialog.waitFor();
    expect(await dialog.textContent()).toContain(`${merchant.subdomain}.stores.localhost`);
    expect(await dialog.getByRole('button').count(), 'a button to publish and one to cancel, nothing else').toBeLessThanOrEqual(2);
    await dialog.getByRole('button', { name: 'انشر', exact: true }).click();
    await expect.poll(async () => pick(await stateOf(), 'publish'), { timeout: 30_000 }).toBe('live');
    const store = await rig.store(`${merchant.subdomain}.stores.localhost`, '/');
    expect(store.status).toBe(200);
    const css = /\/assets\/[0-9a-f-]{36}\/theme\.css/u.exec(store.text)?.[0] ?? '';
    expect((await rig.store(`${merchant.subdomain}.stores.localhost`, css)).text).toContain('m9-first');
  });

  it('says the site is live once the store is active, in Arabic and in English', async () => {
    await newDraft();
    const arabic = await openAndPublish('ar');
    expect(arabic).toContain('موقعك يعمل');
    expect(arabic).not.toContain('بانتظار مراجعة');
    await page.locator('#modal-sheet').getByRole('button').click();
    await newDraft();
    const english = await openAndPublish('en');
    expect(english).toContain('Your site is running');
    expect(english).not.toContain('waiting for the platform');
    const drawn = await drawnSheet();
    expect(drawn.lines[0], 'the heading as drawn').toBe('Your site is running');
    expect(drawn.lines.filter((line) => ARABIC.test(line)), 'no Arabic left on the English sheet').toEqual([]);
    expect(drawn.buttons, 'one button, in English').toEqual(['Close']);
    await page.locator('#modal-sheet').getByRole('button').click();
  });

  it('says plainly that the site waits for the platform’s review while the store is pending, never that it is live', async () => {
    await rig.setStoreStatus(merchant.projectId, 'pending_review');
    await newDraft();
    const arabic = await openAndPublish('ar');
    expect(arabic).toContain('بانتظار مراجعة المنصّة');
    expect(arabic).toContain('بمجرّد أن توافق المنصّة');
    expect(arabic, 'no «your site is live» wording').not.toContain('موقعك يعمل');
    expect(arabic).toContain(`${merchant.subdomain}.stores.localhost`);
    await page.locator('#modal-sheet').getByRole('button').click();
    await newDraft();
    const english = await openAndPublish('en');
    expect(english).toContain('waiting for the platform');
    expect(english).toContain('as soon as the platform approves your store');
    expect(english, 'no «your site is live» wording').not.toMatch(/is running|is live/u);
    const drawn = await drawnSheet();
    expect(drawn.lines[0], 'the heading as drawn').toBe("Your site is published and waiting for the platform's review");
    expect(drawn.lines[1], 'the sentence as drawn').toBe('It will go live at this address as soon as the platform approves your store. Until then, visitors see that the store is not available.');
    expect(drawn.lines.filter((line) => ARABIC.test(line)), 'no Arabic left on the English sheet').toEqual([]);
    expect(drawn.buttons, 'one button, in English').toEqual(['Close']);
    await page.locator('#modal-sheet').getByRole('button').click();
    await page.evaluate(() => localStorage.removeItem('nobel.uiLanguage'));
    await rig.setStoreStatus(merchant.projectId, 'active');
  });

  it('had no script error', () => {
    expect(problems).toEqual([]);
  });
});
