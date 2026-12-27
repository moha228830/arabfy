// The visit counting through the real program (spec 18.11): the real listeners, the real render and the real checkout.
// What is counted and what is not, what the order keeps, and that nowhere does the program keep the visitor's address or
// browser.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock, systemClock } from '../../src/kernel/clock.ts';
import { createCheckoutHold } from '../../src/modules/checkout/index.ts';
import { postgresHoldData } from '../../src/modules/checkout/infra/postgres-checkout.ts';
import { createOrdersService } from '../../src/modules/orders/index.ts';
import { createPostgresOrders } from '../../src/modules/orders/infra/postgres-orders.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { createTrafficJobs } from '../../src/modules/traffic/index.ts';
import { createPostgresTrafficMaintenance } from '../../src/modules/traffic/infra/postgres-traffic.ts';
import { seenTotalOf, keyOf } from '../checkout-pages/kit.ts';
import { recordOf } from '../panel/m23-kit.ts';
import { captureLogs, type LogCapture } from '../security/log-capture.ts';
import { bootProgram, type Answer, type Program, type Shop } from '../security/program-kit.ts';
import { BROWSER, MINUTE } from './kit.ts';

/** Addresses and a browser name no other line of the program would hold. */
const AGENT = `${BROWSER} ZubaidaSecretAgent/7`;
const VISITOR_IP = '198.51.100.77';

let program: Program;
let shop: Shop;
let logs: LogCapture;

beforeAll(async () => {
  logs = captureLogs();
  program = await bootProgram({ scheme: 'http', env: { TRUST_PROXY: '127.0.0.1' } });
  shop = await program.shop();
});
afterAll(async () => {
  await program.stop();
  logs.stop();
});

interface Visitor {
  readonly ip?: string;
  readonly agent?: string;
  readonly cookie?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const headersOf = (visitor: Visitor): Record<string, string> => ({
  'x-forwarded-for': visitor.ip ?? VISITOR_IP,
  'user-agent': visitor.agent ?? AGENT,
  ...(visitor.cookie === undefined ? {} : { cookie: visitor.cookie }),
  ...visitor.headers,
});

const beacon = (fields: Readonly<Record<string, string>>, visitor: Visitor = {}, host: string = shop.host): Promise<Answer> =>
  program.send({ host, method: 'POST', path: '/_t/h', body: JSON.stringify(fields), headers: { 'content-type': 'text/plain;charset=UTF-8', ...headersOf(visitor) } });

const get = (path: string, visitor: Visitor = {}, host: string = shop.host): Promise<Answer> => program.send({ host, path, headers: headersOf(visitor) });

const count = async (sql: string, values: readonly unknown[] = []): Promise<number> => Number((await program.td.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${sql}`, [...values])).rows[0]?.n);
const hits = (): Promise<number> => count('traffic_hits WHERE store_id = $1', [shop.storeId]);

const checkoutHost = (): string => `checkout.${program.domains.stores}`;
const form = (fields: Readonly<Record<string, string>>): string => new URLSearchParams(fields).toString();
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** Adds the variant and returns the cart cookie. */
async function addToCart(visitor: Visitor, variantId = shop.variantId): Promise<string> {
  const answer = await program.send({ host: shop.host, method: 'POST', path: '/cart/add', body: form({ id: variantId, quantity: '1' }), headers: { ...FORM, ...headersOf(visitor) } });
  expect(answer.status).toBe(303);
  const cookie = [answer.headers['set-cookie']].flat()[0]?.split(';')[0];
  if (cookie === undefined) throw new Error('no cart cookie');
  return cookie;
}

/** The whole purchase: the checkout page, then the order. Returns the order's id. */
async function buy(cookie: string, visitor: Visitor, phone: string): Promise<string> {
  const started = await program.send({ host: shop.host, method: 'POST', path: '/checkout', body: '', headers: { ...FORM, ...headersOf({ ...visitor, cookie }) } });
  const location = String(started.headers['location']);
  const path = new URL(location).pathname;
  const page = await get(path, visitor, checkoutHost());
  const placed = await program.send({
    host: checkoutHost(),
    method: 'POST',
    path,
    headers: { ...FORM, ...headersOf(visitor) },
    body: form({ idempotency_key: keyOf(page.body), seen_total: seenTotalOf(page.body), name: 'Buyer', phone, city: 'Riyadh', line1: 'Street 1', zone_id: shop.zoneId, payment_method: 'cod' }),
  });
  expect(placed.status).toBe(303);
  const order = await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 AND phone LIKE $2', [shop.storeId, `%${phone.slice(-8)}`]);
  const id = order.rows[0]?.id;
  if (id === undefined) throw new Error('no order');
  return id;
}

const roll = async (): Promise<void> => {
  const later = createFixedClock(new Date(Date.now() + MINUTE));
  await createTrafficJobs({ maintenance: createPostgresTrafficMaintenance(program.td.db), clock: later }).run();
};

describe('the script and the tag (TRF-4, TRF-16)', () => {
  it('serves a static script from the store itself, under the strict policy', async () => {
    const script = await get('/_t/t.js');
    expect(script.status).toBe(200);
    expect(script.headers['content-type']).toContain('text/javascript');
    expect(script.headers['cache-control']).toContain('max-age');
    expect(String(script.headers['content-security-policy'])).toContain("script-src 'self'");
    expect(script.body).toContain('sendBeacon');
  });

  it('puts the tag on every store page it serves and on none of a preview, and only the tag differs', async () => {
    const home = await get('/');
    expect(home.body).toContain('<script src="/_t/t.js" defer data-page="home"></script>');
    const product = await program.td.admin.query<{ handle: string; id: string }>('SELECT p.handle, p.id FROM catalog_variants v JOIN catalog_products p ON p.store_id = v.store_id AND p.id = v.product_id WHERE v.id = $1', [shop.variantId]);
    const row = product.rows[0];
    const page = await get(`/products/${encodeURIComponent(row?.handle ?? '')}`);
    expect(page.body).toContain(`data-page="product" data-id="${row?.id ?? ''}"`);
    expect((await get('/cart')).body).toContain('data-page="cart"');
    expect((await get('/search?q=x')).body).toContain('data-page="search"');
    expect((await get('/no-such-page')).body).not.toContain('/_t/t.js');

    const version = await program.td.admin.query<{ id: string }>("SELECT id FROM theme_versions WHERE store_id = $1 AND status = 'published'", [shop.storeId]);
    const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(program.td.db), clock: createFixedClock(new Date()) });
    const token = await previews.create({ storeId: shop.storeId, versionId: version.rows[0]?.id ?? '' });
    const preview = await get('/', {}, `${token.token}--${shop.subdomain}.${program.domains.stores}`);
    expect(preview.status).toBe(200);
    expect(preview.body).not.toContain('/_t/t.js');
  });
});

describe('what is counted (TRF-2, TRF-7, TRF-14, TRF-15)', () => {
  it('counts a real visit and nothing else', async () => {
    const before = await hits();
    for (const refused of [
      beacon({ p: 'home' }, { agent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }),
      beacon({ p: 'home' }, { headers: { 'sec-fetch-site': 'cross-site' } }),
      beacon({ p: 'home' }, {}, `abcdefabcdefabcdefab--${shop.subdomain}.${program.domains.stores}`),
      beacon({ p: 'home' }, {}, checkoutHost()),
      beacon({ p: 'nothing' }),
    ]) await refused;
    expect(await hits()).toBe(before);
    expect((await beacon({ p: 'home' }, { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(204);
    expect(await hits()).toBe(before + 1);

    const pending = await program.shop({ status: 'pending_review' });
    expect((await get('/', {}, pending.host)).body).not.toContain('/_t/t.js');
    await beacon({ p: 'home' }, {}, pending.host);
    expect(await count('traffic_hits WHERE store_id = $1', [pending.storeId])).toBe(0);
  });

  it('gives the order of a shopper the source and campaign of their session, and no one else any', async () => {
    const visitor = { ip: '198.51.100.90' };
    await beacon({ p: 'home', r: 'google.com' }, visitor);
    const cookie = await addToCart(visitor);
    // The same shopper comes back by an advertisement: the cart stays with the session it was made in.
    const orderId = await buy(cookie, visitor, '0511122290');
    const order = await program.td.admin.query('SELECT traffic_source, utm_source, traffic_session_id FROM orders WHERE id = $1', [orderId]);
    expect(order.rows[0]).toMatchObject({ traffic_source: 'search', utm_source: null });
    expect(order.rows[0]?.['traffic_session_id']).not.toBeNull();

    const campaign = { ip: '198.51.100.91' };
    await beacon({ p: 'home', m: 'cpc', s: 'meta', c: 'Spring' }, campaign);
    const second = await buy(await addToCart(campaign), campaign, '0511122291');
    const paid = await program.td.admin.query('SELECT traffic_source, utm_source, utm_medium, utm_campaign FROM orders WHERE id = $1', [second]);
    expect(paid.rows[0]).toMatchObject({ traffic_source: 'paid', utm_source: 'meta', utm_medium: 'cpc', utm_campaign: 'Spring' });

    // A shopper who never ran the script has no session: their order has none.
    const silent = { ip: '198.51.100.92' };
    const third = await buy(await addToCart(silent), silent, '0511122292');
    const none = await program.td.admin.query('SELECT traffic_source, traffic_session_id FROM orders WHERE id = $1', [third]);
    expect(none.rows[0]).toEqual({ traffic_source: null, traffic_session_id: null });

    await roll();
    const totals = await program.td.admin.query("SELECT sum(sessions)::int AS sessions, sum(carted)::int AS carted, sum(checkout)::int AS checkout, sum(ordered)::int AS ordered, sum(orders)::int AS orders FROM traffic_hourly WHERE store_id = $1 AND dim = 'total'", [shop.storeId]);
    // Three sessions with a shopper who added, plus the one of the first test that only looked.
    expect(totals.rows[0]).toMatchObject({ carted: 2, checkout: 2, ordered: 2, orders: 2 });
    const top = await program.td.admin.query('SELECT sum(carted)::int AS carted FROM traffic_product_hourly WHERE store_id = $1', [shop.storeId]);
    expect(top.rows[0]).toMatchObject({ carted: 2 });
  });

  it('never lets an order\'s source be written or changed (TRF-9)', async () => {
    const [order] = (await program.td.admin.query<{ id: string }>('SELECT id FROM orders WHERE store_id = $1 AND traffic_source IS NOT NULL LIMIT 1', [shop.storeId])).rows;
    for (const change of ["traffic_source = 'direct'", "utm_campaign = 'x'", 'traffic_session_id = NULL']) {
      await expect(program.td.admin.query(`UPDATE orders SET ${change} WHERE id = $1`, [order?.id]), change).rejects.toThrow(/orders\.immutable/u);
    }
  });

  it('gives an order made outside the storefront checkout none', async () => {
    const orders = createOrdersService({ repository: createPostgresOrders(program.td.db, createCheckoutHold({ data: postgresHoldData, clock: systemClock }), systemClock), clock: systemClock });
    const product = await program.td.admin.query<{ id: string }>('SELECT id FROM catalog_variants WHERE store_id = $1 AND id = $2', [shop.storeId, shop.variantId]);
    const placed = await orders.placeOrder({
      storeId: shop.storeId,
      checkoutSession: randomUUID(),
      idempotencyKey: randomUUID(),
      ip: '10.1.1.1',
      channel: 'online_store',
      language: 'en',
      customer: { name: 'Direct', phone: '0511122299', email: '' },
      address: { city: 'Riyadh', line1: 'Street 1', line2: '', notes: '' },
      request: { lines: [{ variantId: product.rows[0]?.id ?? '', quantity: 1 }], zoneId: shop.zoneId, paymentMethod: 'cod' },
    });
    const order = await program.td.admin.query('SELECT traffic_source, traffic_session_id, utm_campaign FROM orders WHERE id = $1', [placed.orderId]);
    expect(order.rows[0]).toEqual({ traffic_source: null, traffic_session_id: null, utm_campaign: null });
  });
});

describe('nothing keeps the visitor (TRF-6, TRF-17)', () => {
  it('holds the address and the browser in no traffic table, event or log line', async () => {
    const tables = (await program.td.admin.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND (tablename LIKE 'traffic\\_%' OR tablename IN ('outbox_events', 'idempotency_keys', 'audit_log'))")).rows;
    expect(tables.length).toBeGreaterThan(8);
    for (const { name } of tables) {
      const dump = (await program.td.admin.query<{ text: string }>(`SELECT coalesce(string_agg(t::text, ' '), '') AS text FROM "${name}" t`)).rows[0]?.text ?? '';
      expect(dump, name).not.toContain('198.51.100.');
      expect(dump, name).not.toContain('ZubaidaSecretAgent');
    }
    const text = logs.text();
    expect(text).toContain('/_t/h');
    expect(text).not.toContain('198.51.100.');
    expect(text).not.toContain('ZubaidaSecretAgent');
  });

  it('limits the beacon per address: the 301st in a minute is refused (TRF-11)', async () => {
    const flood = { ip: '198.51.100.200' };
    const answers: number[] = [];
    for (let i = 0; i < 305; i += 1) answers.push((await beacon({ p: 'home' }, flood)).status);
    expect(answers.filter((s) => s === 204)).toHaveLength(300);
    expect(answers.filter((s) => s === 429)).toHaveLength(5);
    expect((await beacon({ p: 'home' }, { ip: '198.51.100.201' })).status).toBe(204);
  });
});

describe('the report over the API (TRF-12, TRF-13)', () => {
  it("answers the owner with the store's numbers, and no one without a session or from another store", async () => {
    const report = (storeId: string, token?: string): Promise<Answer> =>
      program.send({ host: program.domains.platform, path: `/v1/stores/${storeId}/traffic/report`, storefront: false, headers: token === undefined ? {} : { authorization: `Bearer ${token}` } });
    expect((await report(shop.storeId)).status).toBe(401);
    const owner = await program.services.identity.login({ email: shop.email, password: 'correct horse battery', ip: '10.9.9.9' });
    const answer = await report(shop.storeId, owner.sessionToken);
    expect(answer.status).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(answer.body)).toMatchObject({ totals: { ordered: 2, orders: 2 }, sources: expect.arrayContaining([expect.objectContaining({ source: 'paid' }), expect.objectContaining({ source: 'search' })]) });
    const other = await program.shop();
    expect((await report(other.storeId, owner.sessionToken)).status).toBe(404);
  });

  it("shows the source on the order the merchant opens, and nothing on an order without one (TRF-10)", async () => {
    const owner = await program.services.identity.login({ email: shop.email, password: 'correct horse battery', ip: '10.9.9.9' });
    const open = async (id: string): Promise<Record<string, unknown>> => {
      const answer = await program.send({ host: program.domains.platform, path: `/v1/stores/${shop.storeId}/sales/orders/${id}`, storefront: false, headers: { authorization: `Bearer ${owner.sessionToken}` } });
      expect(answer.status).toBe(200);
      return recordOf(JSON.parse(answer.body));
    };
    const idOf = async (where: string): Promise<string> => (await program.td.admin.query<{ id: string }>(`SELECT id FROM orders WHERE store_id = $1 AND ${where} LIMIT 1`, [shop.storeId])).rows[0]?.id ?? '';
    expect((await open(await idOf("traffic_source = 'paid'")))['traffic']).toEqual({ source: 'paid', utmSource: 'meta', utmMedium: 'cpc', utmCampaign: 'Spring' });
    expect(await open(await idOf('traffic_source IS NULL'))).not.toHaveProperty('traffic');
  });
});
