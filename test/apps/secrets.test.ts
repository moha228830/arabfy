// APP-4 (spec 18.4): a merchant's gateway keys are kept encrypted under the keyring outside the database, and never come back:
// not in any answer, not in the logs, not in the activity log, not in the app's own rows. The panel may learn that a key is set,
// and at most its last four characters. Rotating the keyring leaves the keys readable.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { rotateSecrets } from '../../src/kernel/secrets/index.ts';
import { APPS_MESSAGES } from '../../src/modules/apps/http/messages.ts';
import { appsRoutes, installInboundBody } from '../../src/modules/apps/http/routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { PAYMENTS_MESSAGES } from '../../src/modules/payments/http/messages.ts';
import { captureLogs, type LogCapture } from '../security/log-capture.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { MOYASAR_KEY, MOYASAR_TOKEN, MYFATOORAH_SECRET, MYFATOORAH_TOKEN, PAYMOB_HMAC, PAYMOB_SECRET, closeRig, composeAgain, createAppsRig, makeVariant, payOnMoyasar, ringOf, startMoyasarCard, type AppsRig } from './kit.ts';

let rig: AppsRig;
let fx: Fixture;
let token: string;
let logs: LogCapture;
const answers: string[] = [];

/** Every piece of a secret worth looking for: the whole, and any run of eight characters in it. */
function pieces(secret: string): string[] {
  const out = [secret];
  for (let i = 0; i + 8 <= secret.length; i += 1) out.push(secret.slice(i, i + 8));
  return out;
}
const SECRETS = [MOYASAR_KEY, MOYASAR_TOKEN, PAYMOB_SECRET, PAYMOB_HMAC, MYFATOORAH_TOKEN, MYFATOORAH_SECRET];
const WORDS = SECRETS.flatMap(pieces);

function leaks(text: string): string[] {
  return WORDS.filter((w) => text.includes(w));
}

beforeAll(async () => {
  logs = captureLogs();
  rig = await createAppsRig();
  await rig.admin.query("UPDATE store_profile SET currency = 'SAR' WHERE store_id = $1", [rig.shop.storeId]);
  fx = await createFixture({
    bare: true,
    server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, PAYMENTS_MESSAGES, APPS_MESSAGES)), logger: { level: 'info' } },
    prepare: installInboundBody,
    extra: [appsRoutes({ apps: rig.composition.apps })],
  });
  token = fx.join(ACCOUNT_A, { ...rig.merchant, id: ACCOUNT_A.id });
});
afterAll(async () => {
  logs.stop();
  await fx.server.close();
  await closeRig(rig);
});

const base = (): string => `/v1/stores/${rig.shop.storeId}/apps`;
async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object, language = 'en'): Promise<{ status: number; text: string }> {
  const response = await fx.server.app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'accept-language': language }, ...(body === undefined ? {} : { payload: body }) });
  answers.push(response.body);
  return { status: response.statusCode, text: response.body };
}

describe('APP-4: keys never come back', () => {
  it('shows nothing of a key before it is saved, when it is saved, and after, in any answer, in either language', async () => {
    expect((await call('GET', base())).status).toBe(200);
    expect((await call('POST', `${base()}/moyasar/install`)).status).toBe(201);
    const saved = await call('PUT', `${base()}/moyasar/settings`, { fields: { secret_key: MOYASAR_KEY, webhook_secret: MOYASAR_TOKEN } });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(MOYASAR_KEY);
    expect((await call('POST', `${base()}/moyasar/enable`)).status).toBe(200);
    for (const language of ['en', 'ar']) {
      const one = await call('GET', `${base()}/moyasar`, undefined, language);
      expect(one.text).not.toContain(MOYASAR_KEY);
      const field = JSON.parse(one.text).fields.find((f: { key: string }) => f.key === 'secret_key');
      // The panel learns that a key is kept, and the last four characters at most.
      expect(field).toMatchObject({ secret: true, isSet: true, value: null });
      expect(field.hint === null || field.hint === MOYASAR_KEY.slice(-4)).toBe(true);
    }
  });

  it('shows nothing of a key in a refusal that names it: a key of the wrong shape, an unknown field, wrong keys at the provider', async () => {
    const wrongShape = await call('PUT', `${base()}/moyasar/settings`, { fields: { secret_key: `${MOYASAR_KEY}!!bad shape` } });
    expect(wrongShape.status).toBeGreaterThanOrEqual(400);
    const unknown = await call('PUT', `${base()}/moyasar/settings`, { fields: { [`sk_test_${MOYASAR_KEY.slice(-8)}`]: MOYASAR_KEY } });
    expect(unknown.status).toBeGreaterThanOrEqual(400);
    await call('PUT', `${base()}/moyasar/settings`, { fields: { secret_key: 'sk_test_WrongWrong123456' } });
    await call('POST', `${base()}/moyasar/pause`);
    const refused = await call('POST', `${base()}/moyasar/resume`);
    expect(refused.status).toBeLessThan(500);
    await call('PUT', `${base()}/moyasar/settings`, { fields: { secret_key: MOYASAR_KEY } });
    expect(answers.filter((a) => leaks(a).length > 0)).toEqual([]);
  });

  it('keeps keys out of the logs, the activity log, and the rows of the app, through a whole payment', async () => {
    await call('POST', `${base()}/moyasar/resume`);
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 2 }));
    await payOnMoyasar(rig, started.providerRef);
    expect(leaks(logs.text())).toEqual([]);
    for (const table of ['audit_log', 'app_installs', 'app_inbound', 'payment_holds', 'payment_refund_forwards']) {
      const rows = await rig.admin.query(`SELECT row_to_json(t)::text AS j FROM ${table} t`);
      expect(leaks(rows.rows.map((r: { j: string }) => r.j).join('\n')), table).toEqual([]);
    }
    const vault = await rig.admin.query<{ envelope: string }>("SELECT envelope FROM store_secrets WHERE name LIKE 'app.moyasar.%'");
    expect(vault.rows.length).toBe(2);
    expect(leaks(vault.rows.map((r) => r.envelope).join('\n'))).toEqual([]);
    // What the stand-in server saw proves the key was really used: it is the provider's to see, no one else's.
    expect(rig.moyasar.requests.some((r) => r.headers['authorization']?.startsWith('Basic '))).toBe(true);
  });

  it('writes the key to the logs and answers with it nowhere even when the provider fails while it is used', async () => {
    rig.moyasar.failNext(2);
    const before = logs.text().length;
    await call('POST', `${base()}/moyasar/pause`);
    await call('POST', `${base()}/moyasar/resume`);
    expect(leaks(logs.text().slice(before))).toEqual([]);
  });

  it('keeps the keys readable when the keyring is rotated, and unreadable under a keyring that lacks their key', async () => {
    const both = ringOf('both-k2-active');
    const report = await rotateSecrets({ db: rig.catalog.stores.td.db, keyring: both });
    expect(report.rotated).toBeGreaterThan(0);
    const keys = await rig.admin.query<{ key_id: string }>("SELECT DISTINCT key_id FROM store_secrets WHERE name LIKE 'app.moyasar.%'");
    expect(keys.rows.map((r) => r.key_id)).toEqual(['k2']);
    // A program started after the rotation, with the new key only, still uses the saved keys: pausing and resuming asks the provider.
    const after = composeAgain(rig, ringOf('k2'));
    await after.apps.pause(rig.merchant, 'moyasar');
    await after.apps.resume(rig.merchant, 'moyasar');
    const gateway = await after.apps.resolveGateway(rig.shop.storeId, 'card', 'new');
    expect(gateway?.runtime.secrets).toMatchObject({ secret_key: MOYASAR_KEY, webhook_secret: MOYASAR_TOKEN });
    // And the program with the old key alone can no longer read them: the key is what protects them.
    const stale = composeAgain(rig, ringOf('k1'));
    await expect(stale.apps.resolveGateway(rig.shop.storeId, 'card', 'new')).rejects.toThrow();
  });
});

describe('PAY-24: the MyFatoorah token and webhook secret never come back either', () => {
  const fields = { api_token: MYFATOORAH_TOKEN, webhook_secret: MYFATOORAH_SECRET, environment: 'test', region: 'sa' };

  it('shows nothing of them when they are saved, read back, wrong, or used through a whole payment, in answers, logs and rows', async () => {
    // One card gateway per store: Moyasar, which the tests above used, is paused and removed before this one is enabled.
    await call('POST', `${base()}/moyasar/pause`);
    expect((await call('DELETE', `${base()}/moyasar`)).status).toBe(200);
    expect((await call('POST', `${base()}/myfatoorah/install`)).status).toBe(201);
    const saved = await call('PUT', `${base()}/myfatoorah/settings`, { fields });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(MYFATOORAH_TOKEN);
    expect((await call('POST', `${base()}/myfatoorah/enable`)).status).toBe(200);
    for (const language of ['en', 'ar']) {
      const one = await call('GET', `${base()}/myfatoorah`, undefined, language);
      expect(one.text).not.toContain(MYFATOORAH_TOKEN);
      const keys = JSON.parse(one.text).fields.filter((f: { secret: boolean }) => f.secret);
      expect(keys.map((f: { key: string }) => f.key)).toEqual(['api_token', 'webhook_secret']);
      for (const field of keys) expect(field).toMatchObject({ isSet: true, value: null });
      // The environment and the region are plain settings: they are shown.
      expect(JSON.parse(one.text).fields.filter((f: { secret: boolean }) => !f.secret).map((f: { value: string }) => f.value)).toEqual(['test', 'sa']);
    }
    const wrongShape = await call('PUT', `${base()}/myfatoorah/settings`, { fields: { api_token: `${MYFATOORAH_TOKEN}!! bad shape` } });
    expect(wrongShape.status).toBeGreaterThanOrEqual(400);
    await call('PUT', `${base()}/myfatoorah/settings`, { fields: { api_token: 'SK_KWT_WrongWrongWrongWrongWrong' } });
    await call('POST', `${base()}/myfatoorah/pause`);
    expect((await call('POST', `${base()}/myfatoorah/resume`)).status).toBeLessThan(500);
    await call('PUT', `${base()}/myfatoorah/settings`, { fields: { api_token: MYFATOORAH_TOKEN } });
    await call('POST', `${base()}/myfatoorah/resume`);
    const started = await startMoyasarCard(rig, await makeVariant(rig, { stock: 2 }));
    expect(started.providerRef).toMatch(/^[0-9]+$/u);
    const note = rig.myfatoorah.paymentWebhook(started.providerRef, rig.myfatoorah.pay(started.providerRef));
    await rig.composition.apps.receive({ storeId: rig.shop.storeId, appId: 'myfatoorah', body: note.body, headers: note.headers });
    await rig.composition.apps.runDue();
    rig.myfatoorah.failNext(1);
    await call('POST', `${base()}/myfatoorah/pause`);
    await call('POST', `${base()}/myfatoorah/resume`);
    expect(answers.filter((a) => leaks(a).length > 0)).toEqual([]);
    expect(leaks(logs.text())).toEqual([]);
    for (const table of ['audit_log', 'app_installs', 'app_inbound', 'payment_holds', 'payment_refund_forwards']) {
      const rows = await rig.admin.query(`SELECT row_to_json(t)::text AS j FROM ${table} t`);
      expect(leaks(rows.rows.map((r: { j: string }) => r.j).join('\n')), table).toEqual([]);
    }
    const vault = await rig.admin.query<{ envelope: string }>("SELECT envelope FROM store_secrets WHERE name LIKE 'app.myfatoorah.%'");
    expect(vault.rows.length).toBe(2);
    expect(leaks(vault.rows.map((r) => r.envelope).join('\n'))).toEqual([]);
    // What the stand-in saw proves the token was really used, as the provider's to see.
    expect(rig.myfatoorah.requests.some((r) => r.headers['authorization'] === `Bearer ${MYFATOORAH_TOKEN}`)).toBe(true);
  });
});
