// APP-9 (spec 18.4): the routes of the apps. The merchant's are store routes checked like every panel route (a session, the
// scope, the store of the path); the one notification entry is public, answers at once with `received`, takes the bytes as they
// were sent, and is no way to reach another store's payment. Every refusal has words in both languages.
// The route asked below: POST /v1/apps/:storeId/:appId/notify (named so TEN-5 finds the test that covers it).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { APPS_MESSAGES } from '../../src/modules/apps/http/messages.ts';
import { appsRoutes, installInboundBody } from '../../src/modules/apps/http/routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { PAYMENTS_MESSAGES } from '../../src/modules/payments/http/messages.ts';
import { ACCOUNT_A, ACCOUNT_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { listFilesRecursive } from '../support/list-files.ts';
import { MOYASAR_FIELDS, closeRig, createAppsRig, enableGateway, holdRow, makeVariant, otherShop, startMoyasarCard, type AppsRig } from './kit.ts';

let rig: AppsRig;
let fx: Fixture;
let owner: string;

beforeAll(async () => {
  rig = await createAppsRig();
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, PAYMENTS_MESSAGES, APPS_MESSAGES)) },
    prepare: installInboundBody,
    extra: [appsRoutes({ apps: rig.composition.apps })],
  });
  owner = fx.join(ACCOUNT_A, { ...rig.merchant, id: ACCOUNT_A.id });
});
afterAll(async () => {
  await fx.server.close();
  await closeRig(rig);
});

const base = (storeId = rig.shop.storeId): string => `/v1/stores/${storeId}/apps`;
const BODY = z.record(z.string(), z.unknown());
interface Answer { readonly status: number; readonly body: Record<string, unknown> }

async function call(token: string | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, language?: string): Promise<Answer> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['authorization'] = `Bearer ${token}`;
  if (language !== undefined) headers['accept-language'] = language;
  const response = await fx.server.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
  return { status: response.statusCode, body: response.body === '' ? {} : BODY.parse(JSON.parse(response.body)) };
}

async function notify(storeId: string, appId: string, body: Uint8Array, headers: Record<string, string>, language?: string): Promise<Answer> {
  const response = await fx.server.app.inject({
    method: 'POST',
    url: `/v1/apps/${storeId}/${appId}/notify`,
    headers: { 'content-type': 'application/json', ...(language === undefined ? {} : { 'accept-language': language }), ...headers },
    payload: Buffer.from(body),
  });
  return { status: response.statusCode, body: response.body === '' ? {} : BODY.parse(JSON.parse(response.body)) };
}

describe('APP-9: the merchant’s routes', () => {
  it('walk the whole life over HTTP with the shapes the panel reads', async () => {
    expect((await call(owner, 'GET', base())).body).toMatchObject({
      apps: [
        { id: 'moyasar', state: 'not_installed', installable: true },
        { id: 'myfatoorah', state: 'not_installed', installable: true },
        { id: 'aramex', state: 'not_installed', installable: true },
        { id: 'oto', state: 'not_installed', installable: true },
        { id: 'zatca', state: 'not_installed', installable: false },
        { id: 'meta_pixel', state: 'not_installed' },
        { id: 'tiktok_pixel', state: 'not_installed' },
        { id: 'snap_pixel', state: 'not_installed' },
        { id: 'google_tag', state: 'not_installed' },
        { id: 'whatsapp', state: 'not_installed' },
      ],
    });
    expect((await call(owner, 'POST', `${base()}/moyasar/install`)).status).toBe(201);
    const saved = await call(owner, 'PUT', `${base()}/moyasar/settings`, { fields: { ...MOYASAR_FIELDS } });
    expect(saved.body).toMatchObject({ state: 'configured' });
    expect((await call(owner, 'POST', `${base()}/moyasar/enable`)).body).toMatchObject({ state: 'enabled' });
    expect((await call(owner, 'POST', `${base()}/moyasar/pause`)).body).toMatchObject({ state: 'paused' });
    expect((await call(owner, 'POST', `${base()}/moyasar/resume`)).body).toMatchObject({ state: 'enabled' });
    expect((await call(owner, 'POST', `${base()}/moyasar/pause`)).status).toBe(200);
    expect((await call(owner, 'DELETE', `${base()}/moyasar`)).body).toMatchObject({ state: 'not_installed' });
    const notifyUrl = (await call(owner, 'GET', `${base()}/moyasar`)).body['notifyUrl'];
    expect(notifyUrl).toBe(`https://arabfy.test/v1/apps/${rig.shop.storeId}/moyasar/notify`);
  });

  it('need a session, and the scope: to look read_settings, to change write_payments', async () => {
    expect((await call(undefined, 'GET', base())).status).toBe(401);
    const reader = fx.join(ACCOUNT_B, actorOf('staff', ACCOUNT_B.id, rig.shop.storeId, ['read_settings']));
    expect((await call(reader, 'GET', base())).status).toBe(200);
    expect((await call(reader, 'POST', `${base()}/moyasar/install`)).status).toBe(403);
    expect((await call(reader, 'PUT', `${base()}/moyasar/settings`, { fields: {} })).status).toBe(403);
    expect((await call(reader, 'DELETE', `${base()}/moyasar`)).status).toBe(403);
    const nobody = fx.join({ kind: 'account', id: '44444444-4444-4444-8444-444444444444' }, actorOf('staff', '44444444-4444-4444-8444-444444444444', rig.shop.storeId, ['read_orders']));
    expect((await call(nobody, 'GET', base())).status).toBe(403);
  });

  it('are another store’s: a member of one store asking for the id of another is told it does not exist', async () => {
    const other = await otherShop(rig);
    expect((await call(owner, 'GET', base(other.storeId))).status).toBe(404);
    expect((await call(owner, 'POST', `${base(other.storeId)}/moyasar/install`)).status).toBe(404);
  });

  it('refuse a body that is not the shape, an app that does not exist, and answer in the language asked', async () => {
    expect((await call(owner, 'PUT', `${base()}/moyasar/settings`, { fields: { secret_key: 5 } })).status).toBe(400);
    expect((await call(owner, 'PUT', `${base()}/moyasar/settings`, { other: 1 })).status).toBe(400);
    const ar = await call(owner, 'GET', `${base()}/ghost`, undefined, 'ar');
    const en = await call(owner, 'GET', `${base()}/ghost`, undefined, 'en');
    expect([ar.status, en.status]).toEqual([404, 404]);
    expect(JSON.stringify(ar.body)).toContain(APPS_MESSAGES.ar['apps.not_found']);
    expect(JSON.stringify(en.body)).toContain(APPS_MESSAGES.en['apps.not_found']);
  });
});

describe('APP-9: the notification entry', () => {
  it('takes a signed notification with no session, answers received, and leaves the work to the worker', async () => {
    await enableGateway(rig, 'moyasar');
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const note = rig.moyasar.webhook('payment_paid', payment.id);
    expect(await notify(rig.shop.storeId, 'moyasar', note.body, note.headers)).toEqual({ status: 200, body: { received: true } });
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
    await rig.composition.apps.runDue();
    expect((await holdRow(rig, started.orderId)).status).toBe('paid');
  });

  it('refuses a bad signature in the language asked, and an app or a store that is not there', async () => {
    const forged = rig.moyasar.webhook('payment_paid', 'pay_x', { token: 'wrong-token-value-1' });
    const ar = await notify(rig.shop.storeId, 'moyasar', forged.body, forged.headers, 'ar');
    const en = await notify(rig.shop.storeId, 'moyasar', forged.body, forged.headers, 'en');
    expect([ar.status, en.status]).toEqual([400, 400]);
    expect(JSON.stringify(ar.body)).toContain(APPS_MESSAGES.ar['apps.notification_rejected']);
    expect(JSON.stringify(en.body)).toContain(APPS_MESSAGES.en['apps.notification_rejected']);
    expect((await notify(rig.shop.storeId, 'ghost', forged.body, forged.headers)).status).toBe(404);
    expect((await notify(rig.shop.storeId, 'paymob', forged.body, forged.headers)).status).toBe(404);
    expect((await notify('s'.repeat(80), 'moyasar', forged.body, forged.headers)).status).toBe(404);
    expect((await notify('a'.repeat(8), 'm'.repeat(80), forged.body, forged.headers)).status).toBe(404);
  });

  it('asked under another store’s id, changes nothing of this one’s payment', async () => {
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 3 }));
    const payment = rig.moyasar.pay(started.providerRef);
    const note = rig.moyasar.webhook('payment_paid', payment.id);
    const other = await otherShop(rig);
    expect((await notify(other.storeId, 'moyasar', note.body, note.headers)).status).toBe(404);
    await rig.composition.apps.runDue();
    expect((await holdRow(rig, started.orderId)).status).toBe('awaiting');
  });

  it('is not the way for a body larger than a notification can be', async () => {
    const response = await notify(rig.shop.storeId, 'moyasar', new Uint8Array(70 * 1024).fill(32), {});
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });
});

describe('APP-9: the words of the module', () => {
  it('has a sentence in both languages for every code the module raises', async () => {
    const roots = ['src/modules/apps/', 'src/apps/', 'src/compose/apps.ts', 'src/kernel/providers/app-http.ts'].map((p) => fileURLToPath(new URL(`../../${p}`, import.meta.url)));
    const files = (await Promise.all(roots.map((r) => (r.endsWith('.ts') ? Promise.resolve([r]) : listFilesRecursive(r))))).flat();
    const found = new Set<string>();
    for (const file of files.filter((f) => f.endsWith('.ts') && !f.includes('messages'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/AppError\(\s*'[a-z_]+',\s*'(apps\.[a-z_]+)'/gu)) found.add(match[1] ?? '');
    }
    const internal = new Set(['apps.no_adapter', 'apps.outbound_refused']);
    for (const code of [...found].filter((c) => !internal.has(c))) {
      expect(APPS_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(APPS_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
    for (const code of ['apps.keys_rejected', 'apps.provider_unreachable']) expect(APPS_MESSAGES.ar[code] && APPS_MESSAGES.en[code]).toBeTruthy();
    expect(found.size).toBeGreaterThan(10);
  });
});

describe('WAP-5: GET /v1/apps/:storeId/:appId/notify', () => {
  it('is not found for another store, a store that does not exist, and an app that answers no such check', async () => {
    for (const [storeId, appId] of [['99999999-9999-4999-8999-999999999999', 'whatsapp'], [rig.shop.storeId, 'whatsapp'], [rig.shop.storeId, 'moyasar']] as const) {
      const response = await fx.server.app.inject({ method: 'GET', url: `/v1/apps/${storeId}/${appId}/notify?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1` });
      expect(response.statusCode, `${storeId} ${appId}`).toBe(404);
    }
  });
});
