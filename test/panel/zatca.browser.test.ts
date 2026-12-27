// ZTC-13 and ZTC-14 (spec 18.9) in real Chromium: connecting the store to ZATCA step by step (the details, the one-time code, the compliance
// checks, the production certificate, the renewal) with what each failure says and what to do; the ZATCA state beside each invoice and
// credit note; and the view of what was rejected or is overdue. Arabic and English. The server's answers are the contract's (the panel's own
// client is held against the real routes in test/zatca/panel-contract.test.ts); here they are played by a small model of the unit.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, openPanelAt, signUpWithStore } from './m18-kit.ts';
import { AT, json, recordOf, serveM23, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';

const ar = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('ar', key, gaps);
const en = (key: MessageKey, gaps: Record<string, string | number> = {}): string => t('en', key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];
const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);

const SETTINGS = { registered: true, country: 'SA', taxNumber: '399999999900003', rate: '15', pricesIncludeTax: true, taxShipping: true, taxCodFee: true, sellerNameAr: 'مؤسسة النور', sellerNameEn: 'Al Noor', sellerAddressAr: 'الرياض', sellerAddressEn: 'Riyadh', currency: 'SAR', supported: true };
const DETAILS = { environment: 'sandbox', unitName: 'EGS-1', branch: 'Main', industry: 'Retail', shortAddress: 'RRRD2929', street: 'Olaya', buildingNumber: '1234', district: 'Malaz', city: 'Riyadh', postalCode: '12345', idScheme: 'CRN', idNumber: '1010010000', exemptionCode: 'VATEX-SA-29' };
const INVOICES = [1, 2, 3, 4, 5].map((n) => ({ id: `i${String(n)}`, number: `INV-00000${String(n)}`, orderId: `o${String(n)}`, orderNumber: 1000 + n, issuedAt: AT, currency: 'SAR', totalMinor: '11500', taxMinor: '1500', buyer: { name: 'سارة' } }));
const NOTE = { id: 'n1', number: 'CN-000001', invoiceId: 'i1', invoiceNumber: 'INV-000001', orderId: 'o1', kind: 'partial', issuedAt: AT, currency: 'SAR', totalMinor: '5750', taxMinor: '750' };
const STATES: Record<string, { state: string; overdue: boolean }> = {
  i1: { state: 'reported', overdue: false }, i2: { state: 'warnings', overdue: false }, i3: { state: 'rejected', overdue: false }, i4: { state: 'pending', overdue: true }, i5: { state: 'queued', overdue: false }, n1: { state: 'reported', overdue: false },
};
const SUBMISSIONS = [
  { id: 's3', icv: '3', kind: 'invoice', documentId: 'i3', number: 'INV-000003', issuedAt: AT, state: 'rejected', overdue: false, attempts: 1, lastError: '', httpStatus: 400, messages: [{ type: 'error', code: 'BR-KSA-17', message: 'Invoice type code is wrong' }], answeredAt: AT },
  { id: 's4', icv: '4', kind: 'invoice', documentId: 'i4', number: 'INV-000004', issuedAt: AT, state: 'pending', overdue: true, attempts: 6, lastError: 'unreachable', httpStatus: null, messages: [], answeredAt: null },
  { id: 's6', icv: '6', kind: 'credit_note', documentId: 'n2', number: 'CN-000002', issuedAt: AT, state: 'rejected', overdue: false, attempts: 1, lastError: '', httpStatus: 303, messages: [{ type: 'error', code: 'clearance_required', message: 'needs clearance' }], answeredAt: AT },
];

interface World {
  eligible: boolean;
  unit: (typeof DETAILS & { id: string; state: string; failedStep: string | null; failure: unknown; signed: string; updatedAt: string }) | null;
  failNext: { step: string; code: string; messages: { type: string; code: string; message: string }[] } | null;
}
const world: World = { eligible: false, unit: null, failNext: null };
const view = (): unknown => ({ eligible: world.eligible, seller: { taxNumber: SETTINGS.taxNumber, nameAr: SETTINGS.sellerNameAr, nameEn: SETTINGS.sellerNameEn }, unit: world.unit });

beforeAll(async () => {
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  const record = (route: import('playwright').Route): Call => {
    const request = route.request();
    const url = new URL(request.url());
    const raw = request.postData();
    const call: Call = { method: request.method(), path: url.pathname.replace(/^\/v1\/stores\/[^/]+/u, ''), query: url.search, body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
    calls.push(call);
    return call;
  };
  await context.route(/\/v1\/stores\/[^/]+\/tax(\/|\?|$)/u, async (route) => {
    const call = record(route);
    if (call.path === '/tax/settings') return json(route, 200, SETTINGS);
    return json(route, 404, { code: 'not_found', message: call.path });
  });
  await context.route(/\/v1\/stores\/[^/]+\/einvoice(\/|\?|$)/u, async (route) => {
    const call = record(route);
    const { method, path } = call;
    const step = /^\/einvoice\/unit\/(csid|checks|activate|renew)$/u.exec(path)?.[1];
    if (path === '/einvoice/unit' && method === 'GET') return json(route, 200, view());
    if (path === '/einvoice/unit' && method === 'PUT') {
      world.unit = { ...DETAILS, ...recordOf(call.body), id: 'u1', state: 'draft', failedStep: null, failure: null, signed: '0', updatedAt: AT } as World['unit'];
      return json(route, 200, view());
    }
    if (step !== undefined && method === 'POST' && world.unit !== null) {
      if (world.failNext?.step === step) {
        world.unit = { ...world.unit, failedStep: step, failure: { code: world.failNext.code, messages: world.failNext.messages } } as World['unit'];
        world.failNext = null;
        return json(route, 422, { code: `einvoice.${step}_failed`, message: 'ZATCA refused the step' });
      }
      const next = { csid: 'csid_issued', checks: 'checked', activate: 'active', renew: 'active' }[step] ?? world.unit.state;
      world.unit = { ...world.unit, state: next, failedStep: null, failure: null } as World['unit'];
      return json(route, 200, view());
    }
    if (path === '/einvoice/status') return json(route, 200, STATES);
    if (path === '/einvoice/attention') return json(route, 200, { rejected: 2, overdue: 1, pending: 1 });
    if (path === '/einvoice/submissions') return json(route, 200, { items: new URLSearchParams(call.query).get('filter') === 'all' ? [...SUBMISSIONS, { ...SUBMISSIONS[0], id: 's1', icv: '1', documentId: 'i1', number: 'INV-000001', state: 'reported', httpStatus: 200, messages: [] }] : SUBMISSIONS, nextCursor: null });
    return json(route, 404, { code: 'not_found', message: path });
  });
  await serveM23(context, calls, (call, route) => {
    const { method, path } = call;
    if (path === '/sales/invoices' && method === 'GET') return json(route, 200, { items: INVOICES, nextCursor: null }).then(() => true);
    if (path === '/sales/credit-notes' && method === 'GET') return json(route, 200, { items: [NOTE], nextCursor: null }).then(() => true);
    return false;
  });
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});


describe('ZTC-13: connecting to ZATCA', () => {
  it('signs up and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'zatca@example.com', 'متجر الفاتورة');
  });

  it('says why a store that is not registered for VAT cannot connect', async () => {
    await openPanelAt(page, rig, storeId, 'tax');
    await page.getByText(ar('zatca.notEligible')).waitFor();
    expect(await page.getByRole('form', { name: ar('zatca.step.details') }).count()).toBe(0);
  });

  it('shows the four steps for a Saudi store, the details first, and sends the details as typed', async () => {
    world.eligible = true;
    await openPanelAt(page, rig, storeId, 'tax');
    const form = page.getByRole('form', { name: ar('zatca.step.details') });
    await form.waitFor();
    await expectNoSidewaysScroll(page);
    await form.getByLabel(ar('zatca.field.unitName')).fill('EGS-1');
    await form.getByLabel(ar('zatca.field.branch')).fill('Main');
    await form.getByLabel(ar('zatca.field.industry')).fill('Retail');
    await form.getByLabel(ar('zatca.field.shortAddress')).fill('RRRD2929');
    await form.getByLabel(ar('zatca.field.street')).fill('Olaya');
    await form.getByLabel(ar('zatca.field.buildingNumber')).fill('1234');
    await form.getByLabel(ar('zatca.field.district')).fill('Malaz');
    await form.getByLabel(ar('zatca.field.city')).fill('Riyadh');
    await form.getByLabel(ar('zatca.field.postalCode')).fill('12345');
    await form.getByLabel(ar('zatca.field.idNumber')).fill('1010010000');
    await form.getByRole('button', { name: ar('zatca.details.save') }).click();
    await expect.poll(() => lastCall('PUT', '/einvoice/unit')?.body).toEqual(DETAILS);
    await page.getByText(ar('zatca.details.saved')).waitFor();
    expect(await page.locator('[data-unit-state]').getAttribute('data-unit-state')).toBe('draft');
  });

  it('takes only six digits for the one-time code, keeps the button off until there are six, and clears the code after it is sent', async () => {
    const otp = page.getByLabel(ar('zatca.otp.label'));
    const button = page.getByRole('button', { name: ar('zatca.csid.run') });
    await otp.fill('12ab34');
    expect(await otp.inputValue()).toBe('1234');
    expect(await button.isDisabled()).toBe(true);
    world.failNext = { step: 'csid', code: 'otp_rejected', messages: [{ type: 'error', code: 'Invalid-OTP', message: 'Invalid OTP' }] };
    await otp.fill('654321');
    expect(await button.isDisabled()).toBe(false);
    await button.click();
    await expect.poll(() => lastCall('POST', '/einvoice/unit/csid')?.body).toEqual({ otp: '654321' });
    expect(await otp.inputValue()).toBe('');
  });

  it('says what failed, what to do, and ZATCA\'s own words, and leaves the step where it was', async () => {
    await openPanelAt(page, rig, storeId, 'tax');
    const failure = page.locator('[data-failure="otp_rejected"]');
    await failure.waitFor();
    const text = await failure.innerText();
    expect(text).toContain(ar('zatca.failed.step.csid'));
    expect(text).toContain(ar('zatca.failed.otp_rejected'));
    expect(text).toContain('Invalid-OTP: Invalid OTP');
    expect(await page.locator('[data-unit-state]').getAttribute('data-unit-state')).toBe('draft');
  });

  it('goes on with a right code: the test certificate, then the checks (one failing first), then activation', async () => {
    await page.getByLabel(ar('zatca.otp.label')).fill('123345');
    await page.getByRole('button', { name: ar('zatca.csid.run') }).click();
    await page.getByRole('button', { name: ar('zatca.checks.run') }).waitFor();
    expect(await page.locator('[data-unit-state]').getAttribute('data-unit-state')).toBe('csid_issued');
    world.failNext = { step: 'checks', code: 'check_failed', messages: [{ type: 'error', code: 'BR-KSA-49', message: 'The exemption reason is not allowed' }] };
    await page.getByRole('button', { name: ar('zatca.checks.run') }).click();
    const failure = page.locator('[data-failure="check_failed"]');
    await failure.waitFor();
    expect(await failure.innerText()).toContain('BR-KSA-49: The exemption reason is not allowed');
    await page.getByRole('button', { name: ar('zatca.checks.run') }).click();
    await page.getByRole('button', { name: ar('zatca.activate.run') }).waitFor();
    await page.getByRole('button', { name: ar('zatca.activate.run') }).click();
    await page.getByText(ar('zatca.renew.title')).first().waitFor();
    expect(await page.locator('[data-unit-state]').getAttribute('data-unit-state')).toBe('active');
    expect(await page.getByRole('form', { name: ar('zatca.step.details') }).getByRole('button', { name: ar('zatca.details.save') }).isDisabled()).toBe(true);
  });

  it('renews with a new code', async () => {
    await page.getByLabel(ar('zatca.otp.label')).fill('777777');
    await page.getByRole('button', { name: ar('zatca.renew.run') }).click();
    await expect.poll(() => lastCall('POST', '/einvoice/unit/renew')?.body).toEqual({ otp: '777777' });
    await page.getByText(ar('zatca.renew.done')).waitFor();
  });

  it('shows no key, certificate or secret anywhere on the page', async () => {
    const html = await page.content();
    expect(html).not.toMatch(/BEGIN (PRIVATE KEY|CERTIFICATE)/u);
    expect(html).not.toMatch(/binarySecurityToken|private_key|csid_secret/u);
  });
});

describe('ZTC-14: each document\'s state, and what needs the merchant', () => {
  it('shows the ZATCA state beside every invoice and credit note', async () => {
    await openPanelAt(page, rig, storeId, 'tax');
    const invoices = page.getByRole('table', { name: ar('tax.invoices.table') });
    await invoices.getByRole('row').filter({ hasText: 'INV-000001' }).waitFor();
    const state = async (row: string): Promise<string | null> => invoices.getByRole('row').filter({ hasText: row }).locator('[data-zatca-state]').getAttribute('data-zatca-state');
    expect(await state('INV-000001')).toBe('reported');
    expect(await state('INV-000002')).toBe('warnings');
    expect(await state('INV-000003')).toBe('rejected');
    expect(await state('INV-000004')).toBe('overdue');
    expect(await state('INV-000005')).toBe('queued');
    expect(await invoices.getByRole('row').filter({ hasText: 'INV-000004' }).innerText()).toContain(ar('zatca.doc.overdue'));
    expect(await invoices.getByRole('row').filter({ hasText: 'INV-000003' }).innerText()).toContain(ar('zatca.doc.rejected'));
    const notes = page.getByRole('table', { name: ar('tax.notes.table') });
    expect(await notes.locator('[data-zatca-state]').getAttribute('data-zatca-state')).toBe('reported');
    expect(lastCall('GET', '/einvoice/status')?.query).toContain('kind=credit_note');
  });

  it('lists what ZATCA rejected and what is overdue, with its words and the counts, and a clear word for a document that needs clearance', async () => {
    const table = page.getByRole('table', { name: ar('zatca.attention.table') });
    await table.waitFor();
    expect(await page.locator('[data-attention-counts]').innerText()).toBe(ar('zatca.attention.counts', { rejected: 2, overdue: 1, pending: 1 }));
    const rejected = table.locator('[data-submission-state="rejected"]');
    expect(await rejected.count()).toBe(2);
    expect(await rejected.first().innerText()).toContain('BR-KSA-17: Invoice type code is wrong');
    expect(await rejected.last().innerText()).toContain(ar('zatca.attention.clearance'));
    const overdue = table.locator('[data-submission-state="overdue"]');
    expect(await overdue.innerText()).toContain(ar('zatca.doc.overdue'));
    expect(await overdue.innerText()).toContain(ar('zatca.attention.tries', { count: 6 }));
    expect(lastCall('GET', '/einvoice/submissions')?.query).toBe('?filter=attention');
  });

  it('shows every document on request, and goes back', async () => {
    await page.getByRole('button', { name: ar('zatca.attention.all') }).click();
    await page.getByRole('table', { name: ar('zatca.attention.table') }).getByRole('row').filter({ hasText: 'INV-000001' }).waitFor();
    expect(lastCall('GET', '/einvoice/submissions')?.query).toBe('?filter=all');
    await page.getByRole('button', { name: ar('zatca.attention.only') }).click();
    await page.getByRole('button', { name: ar('zatca.attention.all') }).waitFor();
  });
});

describe('ZTC-13, ZTC-14: English and the rules every screen is held to', () => {
  it('reads in English, left to right, with no Arabic of the panel\'s own, and no sideways scroll', async () => {
    await openPanelAt(page, rig, storeId, 'tax', 'en');
    await page.getByRole('table', { name: en('zatca.attention.table') }).waitFor();
    await page.getByText(en('zatca.intro')).waitFor();
    expect(await page.locator('html').getAttribute('dir')).toBe('ltr');
    expect(await page.getByRole('table', { name: en('tax.invoices.table') }).innerText()).toContain(en('zatca.doc.rejected'));
    expect(await arabicOfItsOwn(page, /متجر الفاتورة|مؤسسة النور|الرياض|سارة|EGS|مؤسسة/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
  });

  it('has no console error or refused request on the way, and stays light', async () => {
    expect(problems).toEqual([]);
    expect(await page.evaluate(() => getComputedStyle(document.body).colorScheme)).not.toContain('dark');
  });
});
