// SCL-16 (spec 18.1): every request that changes something accepts an `Idempotency-Key`: the same request twice runs once and
// gives the same answer, and the same key with another body is refused. Two at the same moment never both run.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createFixedClock, type FixedClock } from '../../src/kernel/clock.ts';
import { createPostgresIdempotency } from '../../src/kernel/http/postgres-idempotency.ts';
import type { IdempotencyStore } from '../../src/kernel/http/idempotency.ts';
import { ACCOUNT_A, ACCOUNT_B, STORE_A, STORE_B, actorOf, createFixture, type Fixture } from '../support/http-fixture.ts';
import { z } from 'zod';
import { createHttpKit, type HttpKit } from '../checkout/http-kit.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';

let td: TestDatabase;
let clock: FixedClock;
let store: IdempotencyStore;
const open: Fixture[] = [];
const ran: string[] = [];
const gate = { current: Promise.resolve() };

beforeAll(async () => {
  td = await createTestDatabase();
});
afterAll(async () => {
  await td.drop();
});
afterEach(async () => {
  while (open.length > 0) await open.pop()?.server.close();
  ran.length = 0;
  await td.admin.query('DELETE FROM idempotency_keys');
  gate.current = Promise.resolve();
});

async function rig(): Promise<{ fx: Fixture; token: string; other: string }> {
  clock = createFixedClock('2026-12-24T10:00:00Z');
  store = createPostgresIdempotency({ db: td.db, clock });
  const fx = await createFixture({
    bare: true,
    server: { idempotency: store },
    extra: [
      (routes) => {
        routes.post('/v1/stores/:storeId/things', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, async (call) => {
          await gate.current;
          ran.push('store-thing');
          return { n: ran.length, echo: call.request.body };
        });
        routes.put('/v1/stores/:storeId/things/:thingId', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, () => ({ n: ran.push('put') }));
        routes.patch('/v1/stores/:storeId/things/:thingId', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, () => ({ n: ran.push('patch') }));
        routes.delete('/v1/stores/:storeId/things/:thingId', { kind: 'store', scope: 'write_products', storeParam: 'storeId' }, () => ({ n: ran.push('delete') }));
        routes.get('/v1/stores/:storeId/things', { kind: 'store', scope: 'read_products', storeParam: 'storeId' }, () => ({ n: ran.push('get') }));
        routes.post('/v1/account-things', { kind: 'principal' }, () => ({ n: ran.push('account-thing') }));
        routes.post('/v1/public-things', { kind: 'public' }, () => ({ n: ran.push('public-thing') }));
        routes.post('/v1/public-session', { kind: 'public' }, (call) => {
          ran.push('session');
          return call.reply.header('set-cookie', 'session=secret-token; HttpOnly').send({ n: ran.length });
        });
        routes.post('/v1/boom', { kind: 'public' }, () => {
          ran.push('boom');
          throw new Error('provider down');
        });
      },
    ],
  });
  open.push(fx);
  const token = fx.join(ACCOUNT_A, actorOf('owner', ACCOUNT_A.id, STORE_A, ['write_products', 'read_products']));
  const other = fx.join(ACCOUNT_B, actorOf('owner', ACCOUNT_B.id, STORE_A, ['write_products', 'read_products']));
  fx.join(ACCOUNT_A, actorOf('owner', ACCOUNT_A.id, STORE_B, ['write_products', 'read_products']));
  return { fx, token, other };
}

function post(fx: Fixture, url: string, token: string | undefined, key: string | undefined, body: object = { title: 'a' }, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST') {
  return fx.server.app.inject({
    method,
    url,
    headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...(key === undefined ? {} : { 'idempotency-key': key }) },
    ...(method === 'DELETE' ? {} : { payload: body }),
  });
}

describe('the same request twice', () => {
  it('runs once and gives the same answer, marked as a replay', async () => {
    const { fx, token } = await rig();
    const first = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'key-1');
    const second = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'key-1');
    expect(ran).toEqual(['store-thing']);
    expect(second.statusCode).toBe(first.statusCode);
    expect(second.body).toBe(first.body);
    expect(second.headers['content-type']).toBe(first.headers['content-type']);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    expect(second.headers['idempotent-replayed']).toBe('true');
  });

  it.each([
    ['PUT', 'put'],
    ['PATCH', 'patch'],
    ['DELETE', 'delete'],
  ] as const)('does so for %s', async (method, label) => {
    const { fx, token } = await rig();
    const url = `/v1/stores/${STORE_A}/things/5b7a8a52-0c6e-4d5b-8b1f-7a9f0c3d2e11`;
    await post(fx, url, token, `key-${method}`, {}, method);
    await post(fx, url, token, `key-${method}`, {}, method);
    expect(ran).toEqual([label]);
  });

  it('does so for an account route and for a public route', async () => {
    const { fx, token } = await rig();
    await post(fx, '/v1/account-things', token, 'acct');
    await post(fx, '/v1/account-things', token, 'acct');
    await post(fx, '/v1/public-things', undefined, 'pub');
    await post(fx, '/v1/public-things', undefined, 'pub');
    expect(ran).toEqual(['account-thing', 'public-thing']);
  });

  it('runs every time when no key is sent, and ignores the key on a read', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, undefined);
    await post(fx, `/v1/stores/${STORE_A}/things`, token, undefined);
    await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE_A}/things`, headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g' } });
    await fx.server.app.inject({ method: 'GET', url: `/v1/stores/${STORE_A}/things`, headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g' } });
    expect(ran).toEqual(['store-thing', 'store-thing', 'get', 'get']);
  });
});

describe('the same key with something else', () => {
  it('refuses another body and does not run it', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'key-2', { title: 'a' });
    const second = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'key-2', { title: 'b' });
    expect(second.statusCode).toBe(422);
    expect(second.json()).toMatchObject({ code: 'idempotency.key_reused' });
    expect(ran).toEqual(['store-thing']);
  });

  it('refuses another path (another thing of the same store)', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things/5b7a8a52-0c6e-4d5b-8b1f-7a9f0c3d2e11`, token, 'key-3', {}, 'PUT');
    const second = await post(fx, `/v1/stores/${STORE_A}/things/6c8b9b63-1d7f-4e6c-9c2a-8bab1d4e3f22`, token, 'key-3', {}, 'PUT');
    expect(second.statusCode).toBe(422);
    expect(ran).toEqual(['put']);
  });

  it('keeps one caller\'s key apart from another\'s, and one store\'s apart from another\'s', async () => {
    const { fx, token, other } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'shared');
    await post(fx, `/v1/stores/${STORE_A}/things`, other, 'shared');
    await post(fx, `/v1/stores/${STORE_B}/things`, token, 'shared');
    expect(ran).toEqual(['store-thing', 'store-thing', 'store-thing']);
  });

  it.each([[''], ['x'.repeat(256)], ['bad key with a space']])('refuses a key that cannot be one (%j)', async (key) => {
    const { fx, token } = await rig();
    const answered = await post(fx, `/v1/stores/${STORE_A}/things`, token, key);
    expect(answered.statusCode).toBe(400);
    expect(answered.json()).toMatchObject({ code: 'idempotency.key_invalid' });
    expect(ran).toEqual([]);
  });
});

describe('two at the same moment', () => {
  it('runs one, answers the other 409 while it runs, and replays once it is done', async () => {
    const { fx, token } = await rig();
    const release = Promise.withResolvers<void>();
    gate.current = release.promise;
    const first = post(fx, `/v1/stores/${STORE_A}/things`, token, 'race');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const second = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'race');
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ code: 'idempotency.in_progress' });
    release.resolve();
    const done = await first;
    const third = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'race');
    expect(ran).toEqual(['store-thing']);
    expect(third.body).toBe(done.body);
  });

  it('never runs a request twice however many arrive together', async () => {
    const { fx, token } = await rig();
    const answers = await Promise.all(Array.from({ length: 8 }, () => post(fx, `/v1/stores/${STORE_A}/things`, token, 'burst')));
    expect(ran).toEqual(['store-thing']);
    expect(answers.filter((a) => a.statusCode === 200).length).toBeGreaterThanOrEqual(1);
    expect(answers.every((a) => a.statusCode === 200 || a.statusCode === 409)).toBe(true);
  });

  it('lets a claim whose request died be taken over after a few minutes', async () => {
    const { fx, token } = await rig();
    await td.admin.query(
      `INSERT INTO idempotency_keys (store_id, caller, key, fingerprint, created_at, expires_at) VALUES ($1, $2, 'dead', 'whatever', $3, $4)`,
      [STORE_A, `actor:${ACCOUNT_A.id}`, new Date(clock.now().getTime() - 10 * 60_000), new Date(clock.now().getTime() + 3_600_000)],
    );
    const answered = await post(fx, `/v1/stores/${STORE_A}/things`, token, 'dead');
    expect(answered.statusCode).toBe(200);
    expect(ran).toEqual(['store-thing']);
  });
});

describe('what is kept', () => {
  it('does not keep an answer that was a failure of ours: the retry runs again', async () => {
    const { fx } = await rig();
    expect((await post(fx, '/v1/boom', undefined, 'boom')).statusCode).toBe(500);
    expect((await post(fx, '/v1/boom', undefined, 'boom')).statusCode).toBe(500);
    expect(ran).toEqual(['boom', 'boom']);
  });

  it('does not keep an answer that sets a cookie: the session is not stored', async () => {
    const { fx } = await rig();
    await post(fx, '/v1/public-session', undefined, 'sess');
    await post(fx, '/v1/public-session', undefined, 'sess');
    expect(ran).toEqual(['session', 'session']);
    const rows = await td.admin.query<{ body: Buffer | null }>(`SELECT body FROM idempotency_keys WHERE key = 'sess'`);
    expect(rows.rows).toEqual([]);
  });

  it('keeps a store route\'s answer under that store and an account route\'s under the platform scope', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'where-store');
    await post(fx, '/v1/account-things', token, 'where-account');
    const rows = await td.admin.query<{ key: string; store_id: string }>(`SELECT key, store_id FROM idempotency_keys WHERE key LIKE 'where-%' ORDER BY key`);
    expect(rows.rows).toEqual([
      { key: 'where-account', store_id: '00000000-0000-0000-0000-000000000000' },
      { key: 'where-store', store_id: STORE_A },
    ]);
  });

  it('shows one store nothing of another\'s keys (row level security)', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'private-a');
    const seen = await td.db.withStore(STORE_B, async (tx) => {
      const { sql } = await import('kysely');
      return (await sql<{ key: string }>`SELECT key FROM idempotency_keys`.execute(tx)).rows;
    });
    expect(seen.map((row) => row.key)).not.toContain('private-a');
  });
});

describe('expiry', () => {
  it('forgets a key after 24 hours, and the sweep deletes what has expired', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'old');
    await post(fx, '/v1/account-things', token, 'old-account');
    clock.advance(23 * 3_600_000);
    expect(await store.sweep()).toBe(0);
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'young');
    clock.advance(2 * 3_600_000);
    expect(await store.sweep()).toBe(2);
    const left = await td.admin.query<{ key: string }>(`SELECT key FROM idempotency_keys WHERE key IN ('old', 'old-account', 'young') ORDER BY key`);
    expect(left.rows.map((row) => row.key)).toEqual(['young']);
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'old');
    expect(ran.filter((label) => label === 'store-thing')).toHaveLength(3);
  });

  it('runs the key of an expired row again even before the sweep has come', async () => {
    const { fx, token } = await rig();
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'lapsed');
    clock.advance(25 * 3_600_000);
    await post(fx, `/v1/stores/${STORE_A}/things`, token, 'lapsed');
    expect(ran).toEqual(['store-thing', 'store-thing']);
  });
});

describe('the storefront listener', () => {
  let kit: HttpKit;
  beforeAll(async () => {
    kit = await createHttpKit({ idempotency: createPostgresIdempotency({ db: td.db, clock: createFixedClock('2026-12-24T10:00:00Z') }) });
  });
  afterAll(async () => {
    await kit.close();
  });

  const JSON_ACCEPT = { accept: 'application/json' } as const;

  async function openedCart(): Promise<{ host: string; cookie: string; variantId: string }> {
    const shop = await kit.newMerchant();
    const v = await kit.variant(shop, { priceMinor: 100n });
    const first = await kit.post(shop.host, '/cart/add', { id: v.variantId, quantity: '1' }, { headers: JSON_ACCEPT });
    const header = first.headers['set-cookie'];
    return { host: shop.host, cookie: typeof header === 'string' ? (header.split(';')[0] ?? '') : '', variantId: v.variantId };
  }

  const itemCount = async (cart: { host: string; cookie: string }): Promise<number> => {
    const read = await kit.get(cart.host, '/cart.json', { cookie: cart.cookie });
    return z.object({ cart: z.object({ itemCount: z.number() }) }).parse(read.body).cart.itemCount;
  };

  it('runs a cart add once when the shopper sends it twice with one key, and answers the same', async () => {
    const cart = await openedCart();
    const headers = { ...JSON_ACCEPT, cookie: cart.cookie, 'idempotency-key': 'cart-key-1' };
    const first = await kit.post(cart.host, '/cart/add', { id: cart.variantId, quantity: '2' }, { headers });
    const second = await kit.post(cart.host, '/cart/add', { id: cart.variantId, quantity: '2' }, { headers });
    expect(second.status).toBe(first.status);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(await itemCount(cart)).toBe(3);
  });

  it('refuses the same key with another body, and runs nothing', async () => {
    const cart = await openedCart();
    const headers = { ...JSON_ACCEPT, cookie: cart.cookie, 'idempotency-key': 'cart-key-2' };
    await kit.post(cart.host, '/cart/add', { id: cart.variantId, quantity: '1' }, { headers });
    const other = await kit.post(cart.host, '/cart/add', { id: cart.variantId, quantity: '5' }, { headers });
    expect(other.status).toBe(422);
    expect(await itemCount(cart)).toBe(2);
  });

  it('keeps one shopper\'s key apart from another\'s, and replays a redirect with its place', async () => {
    const a = await openedCart();
    const b = await openedCart();
    const key = { 'idempotency-key': 'same-key' };
    await kit.post(a.host, '/cart/add', { id: a.variantId }, { headers: { ...key, cookie: a.cookie } });
    await kit.post(b.host, '/cart/add', { id: b.variantId }, { headers: { ...key, cookie: b.cookie } });
    expect(await itemCount(a)).toBe(2);
    expect(await itemCount(b)).toBe(2);
    const redirect = await kit.post(a.host, '/cart/add', { id: a.variantId }, { headers: { ...key, cookie: a.cookie } });
    expect(redirect.status).toBe(303);
    expect(redirect.headers['location']).toBe('/cart');
    expect(redirect.headers['idempotent-replayed']).toBe('true');
    expect(await itemCount(a)).toBe(2);
  });
});
