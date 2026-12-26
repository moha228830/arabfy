// CAR-14: a merchant's carrier keys, tokens and passwords are kept encrypted outside the app's own rows and never come back: not in an
// answer, not in a refusal, not in the logs, not in the activity log, not in the rows of the app, the notifications or the parcel; and
// a carrier that fails or refuses them reaches the merchant as one plain code. What the carrier's stand-in saw proves they were used.
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CurrencyCode } from '../../src/kernel/money/currencies.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../../src/kernel/http/messages.ts';
import { mergeMessages } from '../../src/kernel/http/merge-messages.ts';
import { APPS_MESSAGES } from '../../src/modules/apps/http/messages.ts';
import { appsRoutes, installInboundBody } from '../../src/modules/apps/http/routes.ts';
import { ORDERS_MESSAGES } from '../../src/modules/orders/http/messages.ts';
import { captureLogs, type LogCapture } from '../security/log-capture.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { ARAMEX_FIELDS, OTO_FIELDS, createCarrierRig, type CarrierRig } from './stubs/carrier-rig.ts';
import { BOSTA_SECRET } from './stubs/carrier-kit.ts';

const FIELDS = z.object({ fields: z.array(z.object({ key: z.string(), secret: z.boolean(), isSet: z.boolean(), value: z.string().nullable() })) });

interface Case {
  readonly app: 'bosta' | 'oto' | 'aramex';
  readonly currency: CurrencyCode | undefined;
  /** A setting with a shape, to be given a value of the wrong shape that holds a secret. */
  readonly shaped: string;
  readonly secrets: (t: CarrierRig) => Record<string, string>;
  readonly fields: (t: CarrierRig) => Record<string, string>;
  /** The line in what the carrier's stand-in received that shows the secret was really used. */
  readonly used: (t: CarrierRig) => boolean;
}

const CASES: readonly Case[] = [
  {
    app: 'bosta',
    currency: 'EGP',
    shaped: 'api_key',
    secrets: (t) => ({ api_key: t.bosta.apiKey, webhook_secret: BOSTA_SECRET }),
    fields: (t) => ({ api_key: t.bosta.apiKey, webhook_secret: BOSTA_SECRET, business_location_id: 'loc-0001', environment: 'test' }),
    used: (t) => t.bosta.requests.some((r) => r.headers['authorization'] === t.bosta.apiKey),
  },
  {
    app: 'oto',
    currency: undefined,
    shaped: 'refresh_token',
    secrets: (t) => ({ refresh_token: t.oto.refreshToken, webhook_secret: t.oto.secretKey }),
    fields: (t) => OTO_FIELDS(t.oto),
    used: (t) => t.oto.requests.some((r) => JSON.stringify(r.json ?? {}).includes(t.oto.refreshToken)),
  },
  {
    app: 'aramex',
    currency: undefined,
    shaped: 'account_pin',
    secrets: (t) => ({ password: t.aramex.client['Password'] ?? '', username: t.aramex.client['UserName'] ?? '' }),
    fields: (t) => ARAMEX_FIELDS(t.aramex),
    used: (t) => t.aramex.requests.some((r) => JSON.stringify(r.json ?? {}).includes(t.aramex.client['Password'] ?? '?')),
  },
];

/** Every piece of a secret worth looking for: the whole, and any run of ten characters in it. */
function pieces(secret: string): string[] {
  const out = [secret];
  for (let i = 0; i + 10 <= secret.length; i += 1) out.push(secret.slice(i, i + 10));
  return out;
}

describe.each(CASES)('CAR-14: the keys of $app never come back', (c) => {
  let t: CarrierRig;
  let fx: Fixture;
  let token: string;
  let logs: LogCapture;
  let words: string[];
  const answers: string[] = [];
  beforeAll(async () => {
    logs = captureLogs();
    t = await createCarrierRig(c.currency);
    words = Object.values(c.secrets(t)).flatMap(pieces);
    fx = await createFixture({
      bare: true,
      server: { messages: createMessageCatalog(mergeMessages(KERNEL_MESSAGES, ORDERS_MESSAGES, APPS_MESSAGES)), logger: { level: 'info' } },
      prepare: installInboundBody,
      extra: [appsRoutes({ apps: t.composition.apps })],
    });
    token = fx.join(ACCOUNT_A, { ...t.staff, id: ACCOUNT_A.id });
  });
  afterAll(async () => {
    logs.stop();
    await fx.server.close();
    await t.close();
  });

  const leaks = (text: string): string[] => words.filter((w) => text.includes(w));
  const base = (): string => `/v1/stores/${t.shop.storeId}/apps`;
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: object, language = 'en'): Promise<{ status: number; text: string }> {
    const response = await fx.server.app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'accept-language': language }, ...(body === undefined ? {} : { payload: body }) });
    answers.push(response.body);
    return { status: response.statusCode, text: response.body };
  }

  it('shows nothing of a key before it is saved, when it is saved, and after, in either language', async () => {
    expect((await call('GET', base())).status).toBe(200);
    expect((await call('POST', `${base()}/${c.app}/install`)).status).toBe(201);
    expect((await call('PUT', `${base()}/${c.app}/settings`, { fields: c.fields(t) })).status).toBe(200);
    expect((await call('POST', `${base()}/${c.app}/enable`)).status).toBe(200);
    for (const language of ['en', 'ar']) {
      const one = await call('GET', `${base()}/${c.app}`, undefined, language);
      const fields = FIELDS.parse(JSON.parse(one.text)).fields;
      for (const field of fields.filter((f) => f.secret)) expect(field).toMatchObject({ isSet: true, value: null });
      expect(fields.filter((f) => !f.secret).every((f) => f.value !== null)).toBe(true);
    }
    expect(answers.filter((a) => leaks(a).length > 0)).toEqual([]);
  });

  it('shows nothing of a key in a refusal that names it, or when the carrier is given wrong keys', async () => {
    const secret = Object.values(c.secrets(t))[0] ?? '';
    expect((await call('PUT', `${base()}/${c.app}/settings`, { fields: { [c.shaped]: `${secret}!! bad shape` } })).status).toBeGreaterThanOrEqual(400);
    expect((await call('PUT', `${base()}/${c.app}/settings`, { fields: { [`k_${secret.slice(-8)}`]: secret } })).status).toBeGreaterThanOrEqual(400);
    expect(answers.filter((a) => leaks(a).length > 0)).toEqual([]);
  });

  it('keeps keys out of the logs, the activity log and every row, through a waybill, a notification, a refresh and a carrier that fails', async () => {
    const phone = c.currency === 'EGP' ? { phone: `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}` } : {};
    const v = await t.variant({ priceMinor: 3000n });
    const placed = await t.place({ lines: [{ variantId: v.variantId, quantity: 1 }], method: 'cod', ...phone });
    await t.confirm(placed.orderId);
    const shipmentId = (await t.carrierOrders.getOrder(t.staff, placed.orderId)).shipments[0]?.id ?? '';
    const made = await t.carrierOrders.createWaybill(t.staff, placed.orderId, shipmentId, c.app);
    const waybill = made.shipments[0]?.waybill ?? '';
    expect(JSON.stringify(made)).not.toMatch(new RegExp(words.slice(0, 1).map((w) => w.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'u'));
    if (c.app === 'bosta') {
      const n = t.bosta.say(waybill, 'out_for_delivery');
      await t.composition.apps.receive({ storeId: t.shop.storeId, appId: 'bosta', body: n.body, headers: n.headers });
    } else if (c.app === 'oto') {
      const n = t.oto.say(waybill, 'out_for_delivery');
      await t.composition.apps.receive({ storeId: t.shop.storeId, appId: 'oto', body: n.body, headers: n.headers });
    } else {
      t.aramex.update(waybill, t.aramex.codeOf('out_for_delivery'));
    }
    await t.composition.apps.runDue();
    expect(JSON.stringify(await t.carrierOrders.refreshTracking(t.staff, placed.orderId, shipmentId))).not.toContain(words[0] ?? '?');
    // The carrier is down while a key is used, and then answers 401 to it.
    const bad = await t.carrierOrders.getOrder(t.staff, placed.orderId);
    t[c.app].failNext(20);
    let failure = '';
    try {
      await t.carrierOrders.refreshTracking(t.staff, bad.id, shipmentId);
    } catch (error) {
      failure = JSON.stringify(error, Object.getOwnPropertyNames(error));
    }
    t[c.app].failNext(0);
    expect(leaks(failure)).toEqual([]);
    expect(leaks(logs.text())).toEqual([]);
    for (const table of ['audit_log', 'app_installs', 'app_inbound', 'shipments', 'orders']) {
      const rows = await t.sql<{ j: string }>(`SELECT row_to_json(x)::text AS j FROM ${table} x`);
      expect(leaks(rows.map((r) => r.j).join('\n')), table).toEqual([]);
    }
    const vault = await t.sql<{ envelope: string }>(`SELECT envelope FROM store_secrets WHERE name LIKE 'app.${c.app}.%'`);
    expect(vault.length).toBe(Object.keys(c.secrets(t)).length + (c.app === 'aramex' ? 2 : 0));
    expect(leaks(vault.map((r) => r.envelope).join('\n'))).toEqual([]);
    expect(c.used(t)).toBe(true);
  });
});
