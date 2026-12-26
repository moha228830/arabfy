// SHP-16: the order page in real Chromium, for the parcels and the returns of spec 18.7. The merchant splits a parcel, joins it back,
// sends one with a courier, gives it a waybill, marks it delivered, then asks for part of it back, approves, and records what came
// back; in Arabic and in English. The order routes are answered by a small in-test server that moves a parcel only by the buttons it
// listed (as the real server does) and records every call, so what the forms SEND is checked exactly.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { t, type MessageKey } from '../../apps/panel/src/lib/i18n.ts';
import { arabicOfItsOwn, expectNoSidewaysScroll, signUpWithStore } from './m18-kit.ts';
import { json, recordOf, type Call } from './m23-kit.ts';
import { startPanelRig, type PanelRig } from './rig.ts';
import { HISTORY, detail } from './sales-fixtures.ts';

const SHOTS = fileURLToPath(new URL('./__shots__/', import.meta.url));
const tr = (lang: 'ar' | 'en', key: MessageKey, gaps: Record<string, string | number> = {}): string => t(lang, key, gaps);

let rig: PanelRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let storeId = '';
const problems: string[] = [];
const calls: Call[] = [];

interface Parcel {
  id: string;
  number: number;
  status: string;
  lines: { orderLineId: string; quantity: number }[];
  courier: { name: string; trackingNumber: string };
  waybill: string;
  labelUrl: string;
}
interface Return {
  id: string;
  number: number;
  status: string;
  reason: string;
  lines: { orderLineId: string; quantity: number; receivedQuantity: number | null; disposition: string | null; refundMinor: string }[];
  refundedMinor: string;
}

/** What each parcel button does and the buttons the parcel then has: the parcel table of the real server, as far as this test walks it. */
const MOVES: Record<string, { to: string; next: string[] }> = {
  prepare: { to: 'preparing', next: ['ship'] },
  ship: { to: 'out_for_delivery', next: ['deliver', 'fail'] },
  deliver: { to: 'delivered', next: ['undeliver'] },
};
const FIRST_BUTTONS = ['prepare'];

/** The one carrier app the store has switched on: the waybill form offers it by name, and no one types an app id. */
const CARRIER_APP = {
  id: 'fake-carrier', kind: 'shipping', name: { ar: 'ناقل تجريبي', en: 'Test carrier' }, description: { ar: 'شركة شحن', en: 'A carrier' }, countries: ['SA'], currencies: ['SAR'], state: 'enabled', installable: true, fields: [], notifyUrl: '', events: [],
};

const world = {
  version: 3,
  parcels: [] as Parcel[],
  buttons: {} as Record<string, string[]>,
  returns: [] as Return[],
  serial: 1,
};

function reset(): void {
  world.version = 3;
  world.serial = 1;
  world.parcels = [{ id: 'sp1', number: 1, status: 'unfulfilled', lines: [{ orderLineId: 'l1', quantity: 2 }], courier: { name: '', trackingNumber: '' }, waybill: '', labelUrl: '' }];
  world.buttons = { sp1: FIRST_BUTTONS };
  world.returns = [];
}

function order(): Record<string, unknown> {
  const live = world.parcels.filter((p) => p.status !== 'cancelled');
  const delivered = live.length > 0 && live.every((p) => p.status === 'delivered');
  return detail({
    version: world.version,
    allowedActions: ['prepare', 'ship', 'cancel'],
    fulfilmentStatus: delivered ? 'delivered' : 'unfulfilled',
    shipments: world.parcels.map((p) => ({ ...p, attempts: 0, cashCollected: false, dueMinor: '0', carrierApp: p.waybill === '' ? '' : 'fake-carrier' })),
    shipmentActions: world.buttons,
  });
}

/** A return as the route answers it: what the test keeps, with the dates and notes the panel reads. */
function full(r: Return): Record<string, unknown> {
  return { ...r, decisionNote: '', refundShippingMinor: '0', refundId: null, requestedAt: '2030-01-06T10:00:00.000Z', decidedAt: null, receivedAt: null };
}

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

function parcelOf(id: string): Parcel {
  const found = world.parcels.find((p) => p.id === id);
  if (found === undefined) throw new Error(`no parcel ${id}`);
  return found;
}

async function serve(route: Route): Promise<void> {
  const request = route.request();
  const path = new URL(request.url()).pathname.replace(/^\/v1\/stores\/[^/]+/u, '');
  const raw = request.postData();
  const call: Call = { method: request.method(), path, query: '', body: raw === null ? undefined : (JSON.parse(raw) as unknown) };
  calls.push(call);
  const body = recordOf(call.body);
  const verb = request.method();
  const bump = (): void => {
    world.version += 1;
  };
  if (path === '/sales/orders/o1' && verb === 'GET') return json(route, 200, order());
  if (path.endsWith('/history')) return json(route, 200, HISTORY);
  if (path.endsWith('/whatsapp')) return json(route, 200, { url: 'https://wa.me/966500000001', message: '' });
  if (path.endsWith('/payments')) return json(route, 200, { currency: 'SAR', entries: [], refunds: [], netCapturedMinor: '14500', refundedMinor: '0', refundableMinor: '14500' });
  const parcel = /^\/sales\/orders\/o1\/shipments\/(sp\d+)\/([a-z-]+)$/u.exec(path);
  if (parcel?.[1] !== undefined && parcel[2] !== undefined && verb === 'POST') {
    const target = parcelOf(parcel[1]);
    const word = parcel[2];
    if (word === 'split') {
      const parts = (Array.isArray(body['parts']) ? body['parts'] : []).map(recordOf);
      world.serial += 1;
      const fresh: Parcel = { id: `sp${String(world.serial)}`, number: world.serial, status: 'unfulfilled', lines: [], courier: { name: '', trackingNumber: '' }, waybill: '', labelUrl: '' };
      for (const part of parts) {
        const line = target.lines.find((l) => l.orderLineId === part['orderLineId']);
        if (line === undefined || typeof part['quantity'] !== 'number') continue;
        line.quantity -= part['quantity'];
        fresh.lines.push({ orderLineId: line.orderLineId, quantity: part['quantity'] });
      }
      world.parcels = [...world.parcels, fresh];
      world.buttons = { ...world.buttons, [fresh.id]: FIRST_BUTTONS };
      bump();
      return json(route, 201, order());
    }
    if (word === 'merge') {
      const into = parcelOf(String(body['intoId']));
      for (const line of target.lines) {
        const same = into.lines.find((l) => l.orderLineId === line.orderLineId);
        if (same === undefined) into.lines.push(line);
        else same.quantity += line.quantity;
      }
      target.status = 'cancelled';
      world.buttons = { ...world.buttons, [target.id]: [] };
      bump();
      return json(route, 200, order());
    }
    if (word === 'waybill') {
      target.waybill = 'FAKE-0001';
      target.labelUrl = 'https://carrier.example.test/label/FAKE-0001';
      bump();
      return json(route, 201, order());
    }
    const move = MOVES[word];
    if (move !== undefined && (world.buttons[target.id] ?? []).includes(word)) {
      if (word === 'ship') target.courier = { name: textOf(body['courierName']), trackingNumber: textOf(body['trackingNumber']) };
      target.status = move.to;
      world.buttons = { ...world.buttons, [target.id]: move.next };
      bump();
      return json(route, 200, order());
    }
    return json(route, 409, { code: 'orders.parcel_move_refused', message: 'لا يمكن تنفيذ هذا الإجراء على الشحنة' });
  }
  if (path === '/sales/orders/o1/returns' && verb === 'GET') return json(route, 200, world.returns.map(full));
  if (path === '/sales/orders/o1/returns' && verb === 'POST') {
    const asked = (Array.isArray(body['lines']) ? body['lines'] : []).map(recordOf);
    const made: Return = {
      id: 'rt1', number: 1, status: 'requested', reason: textOf(body['reason']), refundedMinor: '0',
      lines: asked.map((l) => ({ orderLineId: String(l['lineId']), quantity: Number(l['quantity']), receivedQuantity: null, disposition: null, refundMinor: '0' })),
    };
    world.returns = [made];
    return json(route, 201, full(made));
  }
  const decision = /^\/sales\/orders\/o1\/returns\/rt1\/(approve|refuse|receive)$/u.exec(path);
  if (decision?.[1] !== undefined && verb === 'POST') {
    const found = world.returns[0];
    if (found === undefined) return json(route, 404, { code: 'not_found', message: path });
    if (decision[1] === 'receive') {
      const got = (Array.isArray(body['lines']) ? body['lines'] : []).map(recordOf);
      found.status = 'received';
      found.lines = found.lines.map((l) => {
        const row = got.find((g) => g['lineId'] === l.orderLineId);
        return row === undefined ? l : { ...l, receivedQuantity: Number(row['receivedQuantity']), disposition: String(row['disposition']), refundMinor: String(Number(row['receivedQuantity']) * 7000) };
      });
      found.refundedMinor = String(found.lines.reduce((sum, l) => sum + Number(l.refundMinor), 0));
    } else found.status = decision[1] === 'approve' ? 'approved' : 'refused';
    return json(route, 200, full(found));
  }
  return json(route, 404, { code: 'not_found', message: path });
}

beforeAll(async () => {
  reset();
  await mkdir(SHOTS, { recursive: true });
  rig = await startPanelRig();
  browser = await chromium.launch();
  context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (/Failed to load resource/u.test(message.text())) return;
    if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(`console ${message.type()}: ${message.text()}`);
  });
  await context.route(/\/v1\/stores\/[^/]+\/sales(\/|\?|$)/u, (route) => serve(route));
  await context.route(/\/v1\/stores\/[^/]+\/apps$/u, (route) => json(route, 200, { apps: [CARRIER_APP] }));
});

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function open(language: 'ar' | 'en' = 'ar'): Promise<void> {
  await page.evaluate((l) => localStorage.setItem('nobel.uiLanguage', l), language);
  await page.goto(`${rig.origin}/panel/#/stores/${storeId}/orders/o1`);
  await page.reload();
  await page.waitForSelector('main h1');
}

const lastCall = (method: string, path: string): Call | undefined => calls.findLast((c) => c.method === method && c.path === path);
const parcelCard = (lang: 'ar' | 'en', n: number): ReturnType<Page['getByRole']> => page.getByRole('article', { name: tr(lang, 'shp.parcel.n', { n }) });
const buttonsOf = (lang: 'ar' | 'en', n: number): ReturnType<Page['getByRole']> => parcelCard(lang, n).getByRole('group', { name: tr(lang, 'shp.parcel.actions', { n }) });

describe('SHP-16: parcels on the order page, in Arabic', () => {
  it('signs up through the page and makes a store', async () => {
    storeId = await signUpWithStore(page, rig, 'parcels@example.com', 'متجر الطرود');
  });

  it('shows the one parcel of an open order with its lines and the buttons the server listed', async () => {
    await open();
    const section = page.getByRole('region', { name: tr('ar', 'shp.parcels.title') });
    await section.waitFor();
    expect(await section.textContent()).toContain(tr('ar', 'shp.parcels.one'));
    expect(await parcelCard('ar', 1).textContent()).toContain('قميص قطني × 2');
    expect(await parcelCard('ar', 1).textContent()).toContain(tr('ar', 'shp.status.unfulfilled'));
    expect(await buttonsOf('ar', 1).getByRole('button').allTextContents()).toEqual([tr('ar', 'shp.act.prepare')]);
    // With one parcel the order's own button is still there; it stands for the parcel.
    expect(await page.getByRole('button', { name: tr('ar', 'oaction.prepare') }).count()).toBe(1);
    await page.screenshot({ path: `${SHOTS}shipments.ar.png`, fullPage: true });
  });

  it('refuses a split that moves nothing, or more than the parcel holds, or everything', async () => {
    const card = parcelCard('ar', 1);
    await card.getByRole('button', { name: tr('ar', 'shp.parcel.split') }).click();
    const form = card.getByRole('form', { name: tr('ar', 'shp.parcel.split') });
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.split.go') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'shp.err.split.none'));
    const field = form.getByLabel(`قميص قطني (${tr('ar', 'shp.parcel.split.max', { max: 2 })})`);
    await field.fill('3');
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.split.go') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'shp.err.split.quantity'));
    await field.fill('2');
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.split.go') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'shp.err.split.all'));
    expect(lastCall('POST', '/sales/orders/o1/shipments/sp1/split')).toBeUndefined();
  });

  it('splits one of the two shirts into a parcel of its own and lists both', async () => {
    const form = parcelCard('ar', 1).getByRole('form', { name: tr('ar', 'shp.parcel.split') });
    await form.getByLabel(`قميص قطني (${tr('ar', 'shp.parcel.split.max', { max: 2 })})`).fill('1');
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.split.go') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/split')?.body).toEqual({ parts: [{ orderLineId: 'l1', quantity: 1 }] });
    await parcelCard('ar', 2).waitFor();
    expect(await parcelCard('ar', 1).textContent()).toContain('قميص قطني × 1');
    expect(await parcelCard('ar', 2).textContent()).toContain('قميص قطني × 1');
    expect(await page.getByRole('region', { name: tr('ar', 'shp.parcels.title') }).textContent()).toContain(tr('ar', 'shp.parcels.hint'));
    // The order's own prepare and ship buttons stand for every parcel, so they are not drawn once the order is split.
    expect(await page.getByRole('button', { name: tr('ar', 'oaction.prepare') }).count()).toBe(0);
  });

  it('joins the second parcel back into the first, and splits it again', async () => {
    await parcelCard('ar', 2).getByLabel(tr('ar', 'shp.parcel.merge.into')).selectOption({ label: tr('ar', 'shp.parcel.n', { n: 1 }) });
    await parcelCard('ar', 2).getByRole('button', { name: tr('ar', 'shp.parcel.merge'), exact: true }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp2/merge')?.body).toEqual({ intoId: 'sp1' });
    await expect.poll(async () => parcelCard('ar', 2).count()).toBe(0);
    expect(await parcelCard('ar', 1).textContent()).toContain('قميص قطني × 2');
    await parcelCard('ar', 1).getByRole('button', { name: tr('ar', 'shp.parcel.split') }).click();
    const form = parcelCard('ar', 1).getByRole('form', { name: tr('ar', 'shp.parcel.split') });
    await form.getByLabel(`قميص قطني (${tr('ar', 'shp.parcel.split.max', { max: 2 })})`).fill('1');
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.split.go') }).click();
    await parcelCard('ar', 3).waitFor();
  });

  it('moves a parcel through prepare, ship with a courier and deliver, each by a button the server listed', async () => {
    await buttonsOf('ar', 1).getByRole('button', { name: tr('ar', 'shp.act.prepare') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/prepare')?.body).toEqual({});
    await expect.poll(async () => buttonsOf('ar', 1).getByRole('button').allTextContents()).toEqual([tr('ar', 'shp.act.ship')]);
    expect(await parcelCard('ar', 1).textContent()).toContain(tr('ar', 'shp.status.preparing'));
    await buttonsOf('ar', 1).getByRole('button', { name: tr('ar', 'shp.act.ship') }).click();
    const form = parcelCard('ar', 1).getByRole('form', { name: tr('ar', 'shp.act.ship') });
    await form.getByLabel(tr('ar', 'order.courier.name')).fill('ناقل');
    await form.getByLabel(tr('ar', 'order.courier.tracking')).fill('TRK-77');
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.confirm') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/ship')?.body).toEqual({ courierName: 'ناقل', trackingNumber: 'TRK-77' });
    await expect.poll(async () => buttonsOf('ar', 1).getByRole('button').allTextContents()).toEqual([tr('ar', 'shp.act.deliver'), tr('ar', 'shp.act.fail')]);
    expect(await parcelCard('ar', 1).textContent()).toContain('ناقل · TRK-77');
    // The other parcel did not move.
    expect(await parcelCard('ar', 3).textContent()).toContain(tr('ar', 'shp.status.unfulfilled'));
  });

  it('gives a parcel a waybill from a carrier app, shows its number and its label link, and refuses an empty carrier', async () => {
    const form = parcelCard('ar', 3).getByRole('form', { name: tr('ar', 'shp.parcel.waybill.new') });
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.waybill.create') }).click();
    await form.getByText(tr('ar', 'shp.err.carrier')).waitFor();
    expect(lastCall('POST', '/sales/orders/o1/shipments/sp3/waybill')).toBeUndefined();
    await form.getByLabel(tr('ar', 'shp.parcel.carrier')).selectOption({ label: 'ناقل تجريبي' });
    await form.getByRole('button', { name: tr('ar', 'shp.parcel.waybill.create') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp3/waybill')?.body).toEqual({ carrierApp: 'fake-carrier' });
    const card = parcelCard('ar', 3);
    await card.getByText('FAKE-0001').waitFor();
    const link = card.getByRole('link', { name: tr('ar', 'shp.parcel.label') });
    expect(await link.getAttribute('href')).toBe('https://carrier.example.test/label/FAKE-0001');
    expect(await link.getAttribute('rel')).toContain('noopener');
    await card.getByRole('button', { name: tr('ar', 'shp.parcel.refresh') }).waitFor();
  });

  it('marks the first parcel delivered', async () => {
    await buttonsOf('ar', 1).getByRole('button', { name: tr('ar', 'shp.act.deliver') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/shipments/sp1/deliver')?.body).toEqual({});
    await expect.poll(async () => parcelCard('ar', 1).textContent()).toContain(tr('ar', 'shp.status.delivered'));
  });
});

describe('SHP-16: the returns of the order, in Arabic', () => {
  it('asks for one shirt back, with a reason, and refuses a quantity above what was delivered', async () => {
    const section = page.getByRole('region', { name: tr('ar', 'rtn.title') });
    await section.waitFor();
    await section.getByText(tr('ar', 'rtn.empty')).waitFor();
    const form = section.getByRole('form', { name: tr('ar', 'rtn.new') });
    const field = form.getByLabel(`قميص قطني (${tr('ar', 'shp.parcel.split.max', { max: 1 })})`);
    await field.fill('2');
    await form.getByRole('button', { name: tr('ar', 'rtn.ask') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('ar', 'rtn.err.quantity'));
    expect(lastCall('POST', '/sales/orders/o1/returns')).toBeUndefined();
    await field.fill('1');
    await form.getByLabel(tr('ar', 'order.reason.optional')).fill('المقاس صغير');
    await form.getByRole('button', { name: tr('ar', 'rtn.ask') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/returns')?.body).toEqual({ lines: [{ lineId: 'l1', quantity: 1 }], reason: 'المقاس صغير' });
    await section.getByRole('article', { name: tr('ar', 'rtn.n', { n: 1 }) }).waitFor();
    expect(await section.textContent()).toContain(tr('ar', 'rtn.status.requested'));
  });

  it('approves the return, then records what came back to the shelf, and shows the money that went back', async () => {
    const card = page.getByRole('region', { name: tr('ar', 'rtn.title') }).getByRole('article', { name: tr('ar', 'rtn.n', { n: 1 }) });
    await card.getByRole('button', { name: tr('ar', 'rtn.approve') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/returns/rt1/approve')?.body).toEqual({});
    await card.getByRole('button', { name: tr('ar', 'rtn.receive') }).click();
    const form = card.getByRole('form', { name: tr('ar', 'rtn.receive') });
    await form.getByLabel(tr('ar', 'rtn.disp')).selectOption('write_off');
    await form.getByRole('button', { name: tr('ar', 'rtn.receive.go') }).click();
    await expect.poll(() => lastCall('POST', '/sales/orders/o1/returns/rt1/receive')?.body).toEqual({ lines: [{ lineId: 'l1', receivedQuantity: 1, disposition: 'write_off' }] });
    await page.getByText(tr('ar', 'rtn.refunded', { amount: '70.00 ر.س' })).waitFor();
    const text = await page.getByRole('region', { name: tr('ar', 'rtn.title') }).textContent();
    expect(text).toContain(tr('ar', 'rtn.status.received'));
    expect(text).toContain(tr('ar', 'rtn.disp.write_off'));
    await page.screenshot({ path: `${SHOTS}returns.ar.png`, fullPage: true });
  });
});

describe('SHP-16: English, a phone, and no error', () => {
  it('draws the parcels and the return in English, left to right, with none of the panel’s own Arabic', async () => {
    await open('en');
    await parcelCard('en', 1).waitFor();
    await page.getByRole('region', { name: tr('en', 'rtn.title') }).getByRole('article', { name: tr('en', 'rtn.n', { n: 1 }) }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dir)).toBe('ltr');
    expect(await parcelCard('en', 1).textContent()).toContain(tr('en', 'shp.status.delivered'));
    expect(await parcelCard('en', 1).textContent()).toContain('TRK-77');
    expect(await page.getByRole('region', { name: tr('en', 'rtn.title') }).textContent()).toContain(tr('en', 'rtn.status.received'));
    expect(await arabicOfItsOwn(page, /قميص قطني|ناقل|المقاس صغير|سارة العلي|شارع الأمير سلطان|جدة|الدور الثاني|دفع يدوي \(تحويل\)|ليست فاتورة ضريبية|متجر الطرود/gu)).toBeNull();
    await expectNoSidewaysScroll(page);
    await page.screenshot({ path: `${SHOTS}shipments.en.png`, fullPage: true });
  });

  it('asks the reason of a correction before it sends, in English', async () => {
    await buttonsOf('en', 1).getByRole('button', { name: tr('en', 'shp.act.undeliver') }).click();
    const form = parcelCard('en', 1).getByRole('form', { name: tr('en', 'shp.act.undeliver') });
    await form.getByRole('button', { name: tr('en', 'shp.parcel.confirm') }).click();
    expect(await form.getByRole('alert').textContent()).toContain(tr('en', 'order.reason.missing'));
    expect(lastCall('POST', '/sales/orders/o1/shipments/sp1/undeliver')).toBeUndefined();
  });

  it('fits a phone in both languages without scrolling sideways', async () => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const language of ['ar', 'en'] as const) {
      await open(language);
      await parcelCard(language, 1).waitFor();
      expect(await page.evaluate(() => document.documentElement.dir)).toBe(language === 'ar' ? 'rtl' : 'ltr');
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `${SHOTS}shipments.${language}.phone.png`, fullPage: true });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  it('did all of it without a script error or a policy violation', () => {
    expect(problems).toEqual([]);
  });
});
