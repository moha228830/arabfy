// «ابدأ مع سنونو» (spec 12.1, way 1): the catalogue the page draws, and starting a
// store from a ready theme. What is asked: the shape (UI-5), that a refused form
// makes nothing, that the same operation id is one store, that a failure after
// the store exists leaves no store behind, and that the login the page still
// sends (`owner`) is never read, kept or logged.
//
// Routes with an id, named for the coverage test (the id is a ready theme's, not a store's):
//   GET /api/sanono/:id
//   POST /api/sanono/:id/start
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { ACCOUNT_A } from '../support/http-fixture.ts';
import { errorOf, field, objectsOf } from './kit.ts';
import { recorded, shapeProblems } from './shapes.ts';
import { logoDataUrl, PNG } from './start-fakes.ts';
import { createStartRig, type StartRig } from './start-kit.ts';

let rig: StartRig;
beforeAll(async () => {
  rig = await createStartRig();
});
afterAll(async () => {
  await rig.close();
});

const PASSWORD = 'S3cret-panel-passw0rd!';
let counter = 0;

/** The page's body, as `openSanonoForm` sends it. */
function form(extra: Record<string, unknown> = {}): Record<string, unknown> {
  counter += 1;
  return {
    operationId: `op-${String(counter)}`,
    priceUnits: 0,
    storeName: { ar: 'متجر الورد', en: 'Rose shop' },
    palette: { brand: '#1f1a17', accent: '#f2b84b' },
    fonts: { ar: 'Cairo', en: 'Inter' },
    defaultLanguage: 'ar',
    country: 'QA',
    whatsapp: '5000 1234',
    owner: { email: 'merchant@example.com', password: PASSWORD },
    ...extra,
  };
}

const startUrl = (id = 'maida'): string => `/api/sanono/${id}/start`;
const stores = (): number => rig.fakes.rows.size;
const openStores = (): number => [...rig.fakes.rows.values()].filter((row) => row.summary.status !== 'closed').length;

beforeEach(() => {
  rig.fakes.rows.clear();
  rig.fakes.calls.length = 0;
  rig.start.applied.length = 0;
  rig.start.uploaded.length = 0;
  rig.start.operations.clear();
  rig.logs.length = 0;
});

describe('GET /api/sanono', () => {
  it('groups the shipped themes into sections, in nobel’s shape', async () => {
    const reply = await rig.request('GET', '/api/sanono', { token: null });
    expect(reply.status).toBe(200);
    expect(reply.headers['cache-control']).toBe('public, max-age=60');
    expect(shapeProblems(reply.body, recorded('/api/sanono'))).toEqual([]);
    expect(field(reply.body, 'startable')).toBe(true);
    expect(field(reply.body, 'defaultSection')).toBe('general');
    const sections = objectsOf(reply.body, 'sections');
    expect(sections.map((section) => section['id'])).toEqual(['general', 'restaurant']);
    expect(sections[1]).toMatchObject({ label: { ar: 'مطاعم', en: 'Restaurants' }, soon: 0 });
    const themes = objectsOf(sections[1], 'themes');
    expect(themes.map((theme) => theme['id'])).toEqual(['maida', 'tabaq']);
    expect(themes[0]).toMatchObject({
      name: { ar: 'مائدة', en: 'Maida' },
      blurb: { ar: 'منيو بصور كبيرة.', en: 'A photo-led menu.' },
      available: true,
      tier: 'free',
      tierLabel: { ar: 'مجاني', en: 'Free' },
      priceUnits: 0,
      exampleId: 'maida',
      hasPreview: false,
    });
  });

  it('answers one theme, and «not there» for another', async () => {
    const found = await rig.request('GET', '/api/sanono/tabaq', { token: null });
    expect([found.status, field(field(found.body, 'theme'), 'id')]).toEqual([200, 'tabaq']);
    const missing = await rig.request('GET', '/api/sanono/nothing', { token: null });
    expect([missing.status, errorOf(missing)]).toEqual([404, 'الثيم غير موجود.']);
  });
});

describe('POST /api/sanono/:id/start', () => {
  it('needs a session', async () => {
    const reply = await rig.request('POST', startUrl(), { token: null, body: form() });
    expect(reply.status).toBe(401);
    expect(stores()).toBe(0);
  });

  it('makes the store in the country’s currency, keeps the logo, applies the theme and answers the project', async () => {
    const reply = await rig.request('POST', startUrl('tabaq'), {
      body: form({ country: 'KW', whatsapp: '5012 3456', defaultLanguage: 'en', hours: { ar: 'يوميًا ٩–١١' }, logo: logoDataUrl() }),
    });
    expect(reply.status).toBe(200);
    const [row] = [...rig.fakes.rows.values()];
    expect(stores()).toBe(1);
    expect(field(reply.body, 'project')).toMatchObject({ projectId: row?.summary.id, name: 'متجر الورد' });
    expect(rig.fakes.calls.find((call) => call.name === 'createStore')?.args[1]).toMatchObject({ name: 'متجر الورد', currency: 'KWD', locale: 'en' });
    expect(rig.start.uploaded).toEqual([{ actorStoreId: row?.summary.id, filename: 'logo.png', contentType: 'image/png', size: PNG.byteLength }]);
    expect(rig.start.applied).toHaveLength(1);
    expect(rig.start.applied[0]).toMatchObject({
      storeId: row?.summary.id,
      starterId: 'tabaq',
      actor: { kind: 'account', id: ACCOUNT_A.id },
      choices: {
        storeName: { ar: 'متجر الورد', en: 'Rose shop' },
        palette: { primary: '#1f1a17', secondary: '#f2b84b' },
        fonts: { ar: 'Cairo', en: 'Inter' },
        defaultLanguage: 'en',
        whatsapp: '+96550123456',
        hours: { ar: 'يوميًا ٩–١١' },
      },
    });
    expect(rig.start.applied[0]?.choices.logoMediaId).toMatch(/^[0-9a-f-]{36}$/u);
    // The logo is the store's (its profile), which the themes read as shop.logo; the theme settings no longer carry it.
    const profile = rig.fakes.calls.filter((call) => call.name === 'updateProfile').map((call) => call.args[1]);
    expect(profile).toContainEqual(expect.objectContaining({ logoMediaId: rig.start.applied[0]?.choices.logoMediaId }));
  });

  it('takes «theme» for the colours and for a font as the theme’s own: nothing is chosen for it (DSN-14)', async () => {
    rig.start.applied.length = 0;
    const reply = await rig.request('POST', startUrl(), { body: form({ palette: 'theme', fonts: { ar: 'theme', en: 'Inter' } }) });
    expect(reply.status).toBe(200);
    expect(rig.start.applied[0]?.choices.palette).toBeUndefined();
    expect(rig.start.applied[0]?.choices.fonts).toEqual({ en: 'Inter' });
  });

  it('reads a palette by its id, by {a, b} and by {brand, accent}', async () => {
    for (const palette of ['teal-coral', { a: '#0F5E63', b: '#FF7F66' }, { brand: '#0f5e63', accent: '#ff7f66' }]) {
      rig.start.applied.length = 0;
      const reply = await rig.request('POST', startUrl(), { body: form({ palette }) });
      expect([typeof palette, reply.status]).toEqual([typeof palette, 200]);
      expect(rig.start.applied[0]?.choices.palette).toEqual({ primary: '#0f5e63', secondary: '#ff7f66' });
    }
  });

  it('takes a logo of a full 1 MiB, whose base64 is larger than the server’s ordinary body limit', async () => {
    const logo = Buffer.concat([PNG, Buffer.alloc(1024 * 1024 - PNG.byteLength)]);
    const reply = await rig.request('POST', startUrl(), { body: form({ logo: logoDataUrl(logo) }) });
    expect(reply.status).toBe(200);
    expect(rig.start.uploaded[0]?.size).toBe(1024 * 1024);
  });

  it('maps every country the page offers to its currency', async () => {
    const countries = [
      ['QA', 'QAR', '50001234'],
      ['SA', 'SAR', '0501234567'],
      ['AE', 'AED', '0501234567'],
      ['KW', 'KWD', '50123456'],
      ['BH', 'BHD', '36001234'],
      ['OM', 'OMR', '91234567'],
      ['EG', 'EGP', '01012345678'],
    ] as const;
    for (const [country, currency, whatsapp] of countries) {
      rig.fakes.calls.length = 0;
      const reply = await rig.request('POST', startUrl(), { body: form({ country, whatsapp }) });
      expect([country, reply.status]).toEqual([country, 200]);
      expect(rig.fakes.calls.find((call) => call.name === 'createStore')?.args[1]).toMatchObject({ currency });
    }
  });

  it('is one store however many times the page asks with the same operation id', async () => {
    const body = form();
    const first = await rig.request('POST', startUrl(), { body });
    const second = await rig.request('POST', startUrl(), { body });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(second.body).toEqual(first.body);
    expect(stores()).toBe(1);
    expect(rig.start.applied).toHaveLength(1);
  });

  it('makes one store when two requests of one operation race, and closes the second', async () => {
    const winner = rig.fakes.addStore(ACCOUNT_A.id, { name: 'الأول', subdomain: 'first-one' });
    rig.start.loseRace(winner.id);
    const reply = await rig.request('POST', startUrl(), { body: form() });
    expect(field(field(reply.body, 'project'), 'projectId')).toBe(winner.id);
    expect(openStores()).toBe(1);
  });

  it.each([
    ['an unknown font', { fonts: { ar: 'Comic Sans', en: 'Inter' } }],
    ['an unknown palette id', { palette: 'rainbow' }],
    ['a palette that is not two colours', { palette: { brand: 'red', accent: 'blue' } }],
    ['an unknown country', { country: 'FR' }],
    ['a number of another country', { whatsapp: '+33 6 12 34 56 78' }],
    ['no number', { whatsapp: '' }],
    ['no operation id', { operationId: undefined }],
    ['a bad operation id', { operationId: 'has spaces' }],
    ['no name', { storeName: { ar: '  ' } }],
    ['a name that is too long', { storeName: { ar: 'م'.repeat(61) } }],
    ['a link that is not https', { snoonuUrl: 'http://snoonu.com/x' }],
    ['a logo that is not a picture', { logo: logoDataUrl(Buffer.from('<svg onload=alert(1)></svg>'), 'svg+xml') }],
    ['a logo whose bytes are not what it says', { logo: logoDataUrl(Buffer.from('plain text'), 'png') }],
    ['a logo over 1 MiB', { logo: logoDataUrl(Buffer.concat([PNG, Buffer.alloc(1024 * 1024)])) }],
    ['an unknown language', { defaultLanguage: 'fr' }],
  ])('refuses %s in the page’s words and makes nothing', async (_name, change) => {
    const reply = await rig.request('POST', startUrl(), { body: form(change) });
    expect(reply.status).toBe(400);
    expect(typeof errorOf(reply)).toBe('string');
    expect(stores()).toBe(0);
    expect(rig.start.applied).toHaveLength(0);
    expect(rig.start.operations.size).toBe(0);
  });

  it('refuses a theme the platform does not ship, before anything is made', async () => {
    const reply = await rig.request('POST', startUrl('nothing'), { body: form() });
    expect([reply.status, errorOf(reply)]).toEqual([404, 'الثيم غير موجود.']);
    expect(stores()).toBe(0);
  });

  it('never reads the login the page sends: the account is the login', async () => {
    const withLogin = await rig.request('POST', startUrl(), { body: form() });
    const without = await rig.request('POST', startUrl(), { body: form({ owner: undefined }) });
    const garbage = await rig.request('POST', startUrl(), { body: form({ owner: { email: 'not an email', password: 'x' } }) });
    expect([withLogin.status, without.status, garbage.status]).toEqual([200, 200, 200]);
    const everything = JSON.stringify([rig.fakes.calls, rig.start.applied, rig.start.uploaded, [...rig.fakes.rows.values()], [...rig.start.operations], withLogin.text]);
    expect(everything).not.toContain(PASSWORD);
    expect(everything).not.toContain('merchant@example.com');
    expect(rig.logs.join('')).not.toContain(PASSWORD);
    expect(rig.logs.join('')).not.toContain('merchant@example.com');
  });

  it('does not log the password when the start fails either', async () => {
    rig.start.failStarter('throw');
    const reply = await rig.request('POST', startUrl(), { body: form() });
    expect(reply.status).toBe(500);
    expect(rig.logs.join('')).not.toContain(PASSWORD);
    expect(reply.text).not.toContain(PASSWORD);
  });

  // The page starts a store of its own, so a live theme never meets this today; the endpoint still holds the rule for the day
  // it starts a theme on a store that has one (spec 11.4.1): the answer to the warning travels as `confirmReplace`, and a start
  // without it is refused in words the page already prints.
  describe('a theme started on a store that is live', () => {
    it('forwards the merchant\'s confirmation, and only a true one', async () => {
      await rig.request('POST', startUrl(), { body: form({ confirmReplace: true }) });
      await rig.request('POST', startUrl(), { body: form({ confirmReplace: 'yes' }) });
      await rig.request('POST', startUrl(), { body: form() });
      expect(rig.start.applied.map((call) => call.confirmReplace === true)).toEqual([true, false, false]);
    });

    it('is refused with the sentence that says the design would be replaced, the data kept and the live store untouched', async () => {
      rig.start.failStarter('confirm_required');
      const reply = await rig.request('POST', startUrl(), { body: form() });
      expect(reply.status).toBe(409);
      expect(errorOf(reply)).toBe('هذا المتجر منشور. البدء من قالب جاهز ينشئ مسودة تستبدل التصميم الحالي ولا يمسّ بياناتك، ولا يتغيّر المتجر المنشور حتى تنشر المسودة. أكّد الاستبدال للمتابعة.');
      expect(rig.start.operations.size).toBe(0);
    });
  });

  describe('a failure after the store was made', () => {
    it.each([
      ['the theme fails its gate', () => rig.start.failStarter('gate_failed'), 503],
      ['the theme step throws', () => rig.start.failStarter('throw'), 500],
      ['the media module is down', () => rig.start.failMedia(new AppError('unavailable', 'media.storage_unavailable')), 503],
    ])('closes the store when %s, so the page never lists it', async (_name, fail, status) => {
      fail();
      const reply = await rig.request('POST', startUrl(), { body: form({ logo: logoDataUrl() }) });
      expect(reply.status).toBe(status);
      expect(stores()).toBe(1);
      expect(openStores()).toBe(0);
      expect(rig.start.operations.size).toBe(0);
    });

    it('lets the same operation id try again and make a store', async () => {
      const body = form();
      rig.start.failStarter('gate_failed');
      expect((await rig.request('POST', startUrl(), { body })).status).toBe(503);
      const again = await rig.request('POST', startUrl(), { body });
      expect(again.status).toBe(200);
      expect(openStores()).toBe(1);
    });

    it('says a picture the media rules refuse is the merchant’s to fix', async () => {
      rig.start.failMedia(new AppError('invalid', 'media.not_an_image'));
      const reply = await rig.request('POST', startUrl(), { body: form({ logo: logoDataUrl() }) });
      expect([reply.status, openStores()]).toEqual([400, 0]);
    });
  });
});
