// WHK-1, WHK-2 and WHK-12 (spec 18.12): the endpoints a store adds, the deliveries its events queue, and what purging a
// store removes.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDevKit, MADE_ENDPOINT, type DevKit, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const owner = (of: Shop = shop) => of.merchant.owner.sessionToken;
const add = (body: object, of: Shop = shop) => kit.call({ method: 'POST', url: `${of.base}/webhooks`, token: owner(of), body });

describe('an endpoint', () => {
  it('is https with topics the owner has the scopes for, and its secret is shown once and kept sealed', async () => {
    const made = await add({ url: 'https://hooks.example.com/arabfy', topics: ['order.created', 'product.changed'] });
    expect(made.status).toBe(201);
    expect(made.headers['cache-control']).toBe('no-store');
    const { secret, endpoint } = MADE_ENDPOINT.parse(made.body);
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/u);
    expect(endpoint.topics).toEqual(['order.created', 'product.changed']);
    const listed = await kit.call({ url: `${shop.base}/webhooks`, token: owner() });
    expect(listed.text).toContain(endpoint.id);
    expect(listed.text).not.toContain(secret.slice(6));
    const stored = await kit.rows<{ whole: string }>('SELECT store_secrets::text AS whole FROM store_secrets WHERE name = $1', [`webhook.${endpoint.id}`]);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.whole).not.toContain(secret.slice(6));
    for (const bad of ['http://hooks.example.com/a', 'https://localhost/a', 'https://127.0.0.1/a', 'https://10.0.0.8/a', 'https://169.254.169.254/latest', 'https://[::1]/a', 'https://user:pass@example.com/a', 'nonsense']) {
      expect((await add({ url: bad, topics: ['order.created'] })).status, bad).toBe(400);
    }
    expect((await add({ url: 'https://hooks.example.com/a', topics: [] })).status).toBe(400);
    expect((await add({ url: 'https://hooks.example.com/a', topics: ['order.secret'] })).status).toBe(400);
  });

  it('gives no topic whose scope the maker does not hold, and no more than 10 addresses a store', async () => {
    const actor = { kind: 'owner' as const, id: shop.merchant.actor.id, storeId: shop.merchant.storeId, scopes: new Set(['write_staff', 'read_orders'] as const) };
    await expect(kit.m26a.webhooks.create(actor, { url: 'https://hooks.example.com/s', topics: ['product.changed'] })).rejects.toMatchObject({ code: 'actor.scope_missing' });
    const own = await kit.shop();
    for (let i = 0; i < 10; i += 1) expect((await add({ url: `https://hooks.example.com/${String(i)}`, topics: ['order.created'] }, own)).status).toBe(201);
    expect((await add({ url: 'https://hooks.example.com/11', topics: ['order.created'] }, own)).status).toBe(409);
  });
});

describe('the queue', () => {
  it('has one delivery per subscribed endpoint of the store, however often the event is delivered', async () => {
    const own = await kit.shop();
    const other = await kit.shop();
    const mine = MADE_ENDPOINT.parse((await add({ url: 'https://hooks.example.com/mine', topics: ['order.created'] }, own)).body);
    await add({ url: 'https://hooks.example.com/no-orders', topics: ['product.changed'] }, own);
    await add({ url: 'https://hooks.example.com/theirs', topics: ['order.created'] }, other);
    const order = await kit.place(own);
    await kit.settle();
    const queued = () => kit.rows<{ endpoint_id: string; topic: string; resource_id: string; status: string }>('SELECT endpoint_id, topic, resource_id, status FROM webhook_deliveries WHERE store_id = $1 AND topic = $2', [own.merchant.storeId, 'order.created']);
    expect(await queued()).toEqual([{ endpoint_id: mine.endpoint.id, topic: 'order.created', resource_id: order.orderId, status: 'pending' }]);
    await kit.rows('UPDATE outbox_events SET done_at = NULL, next_attempt_at = created_at WHERE type = $1 AND store_id = $2', ['order.created', own.merchant.storeId]);
    await kit.rows('DELETE FROM outbox_processed WHERE consumer = $1', ['webhooks']);
    await kit.settle();
    expect(await queued()).toHaveLength(1);
    expect(await kit.rows('SELECT 1 FROM webhook_deliveries WHERE store_id = $1', [other.merchant.storeId])).toHaveLength(0);
  });
});

describe('a purged store', () => {
  it('keeps no key, endpoint, delivery or signing secret', async () => {
    const own = await kit.shop();
    await kit.key(own, ['read_orders']);
    const made = MADE_ENDPOINT.parse((await add({ url: 'https://hooks.example.com/gone', topics: ['order.created'] }, own)).body);
    await kit.call({ method: 'POST', url: `${own.base}/webhooks/${made.endpoint.id}/test`, token: owner(own) });
    const count = async () =>
      (
        await kit.rows<{ n: string }>(
          `SELECT ((SELECT count(*) FROM api_keys WHERE store_id = $1) + (SELECT count(*) FROM webhook_endpoints WHERE store_id = $1)
                 + (SELECT count(*) FROM webhook_deliveries WHERE store_id = $1) + (SELECT count(*) FROM store_secrets WHERE store_id = $1 AND name LIKE 'webhook.%'))::text AS n`,
          [own.merchant.storeId],
        )
      )[0]?.n;
    expect(await count()).toBe('4');
    const client = await kit.http.h.td.admin.connect();
    try {
      await client.query('ALTER TABLE stores DISABLE TRIGGER USER');
      await client.query("UPDATE stores SET status = 'deleted', closed_at = now() - interval '40 days', deleted_at = now() WHERE id = $1", [own.merchant.storeId]);
      await client.query('ALTER TABLE stores ENABLE TRIGGER USER');
    } finally {
      client.release();
    }
    await kit.http.h.td.db.withStore(own.merchant.storeId, async (tx) => {
      await sql`SELECT purge_store_data(${own.merchant.storeId}::uuid, now())`.execute(tx);
    });
    expect(await count()).toBe('0');
  });
});
