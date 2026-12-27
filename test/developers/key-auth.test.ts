// KEY-2, KEY-3, KEY-5, KEY-8 and KEY-10 (spec 18.12): a key as the caller of the store's routes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDevKit, type DevKit, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const product = (token: string, of: Shop = shop) => kit.call({ url: `${of.base}/catalog/products/${of.productId}`, token });
const revoke = (id: string) => kit.call({ method: 'POST', url: `${shop.base}/api-keys/${id}/revoke`, token: shop.merchant.owner.sessionToken });

describe('a key on the routes', () => {
  it('does what its scopes allow and nothing else', async () => {
    const { token } = await kit.key(shop, ['read_products']);
    expect((await product(token)).status).toBe(200);
    expect((await kit.call({ url: `${shop.base}/sales/orders`, token })).status).toBe(403);
    expect((await kit.call({ method: 'PATCH', url: `${shop.base}/catalog/products/${shop.productId}`, token, body: { titleEn: 'x' } })).status).toBe(403);

    const writer = await kit.key(shop, ['write_products']);
    expect((await kit.call({ method: 'PATCH', url: `${shop.base}/catalog/products/${shop.productId}`, token: writer.token, body: { titleEn: 'Renamed by a key', version: 1 } })).status).not.toBe(403);
  });

  it('is refused with 401 when the token is wrong, whatever part of it', async () => {
    const { token, publicId } = await kit.key(shop, ['read_products']);
    for (const bad of [`${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`, `arf_${publicId}_${'A'.repeat(43)}`, `arf_${'0'.repeat(16)}_${token.slice(21)}`, 'arf_', 'arf_nonsense']) {
      expect((await product(bad)).status, bad.slice(0, 10)).toBe(401);
    }
  });

  it('gets 404 from another store, not 403', async () => {
    const other = await kit.shop();
    const { token } = await kit.key(shop, ['read_products']);
    expect((await product(token, other)).status).toBe(404);
  });

  it('stops at once when revoked, and when expired', async () => {
    const { token, id } = await kit.key(shop, ['read_products']);
    expect((await product(token)).status).toBe(200);
    expect((await revoke(id)).status).toBe(204);
    expect((await product(token)).status).toBe(401);

    const later = new Date(kit.http.h.clock.now().getTime() + 3_600_000).toISOString();
    const expiring = await kit.key(shop, ['read_products'], { expiresAt: later });
    expect((await product(expiring.token)).status).toBe(200);
    kit.http.h.clock.advance(3_600_000);
    expect((await product(expiring.token)).status).toBe(401);
  });

  it('writes when it was last used at most once a minute', async () => {
    const { token, id } = await kit.key(shop, ['read_products']);
    const lastUsed = async () => (await kit.rows<{ at: Date | null }>('SELECT last_used_at AS at FROM api_keys WHERE id = $1', [id]))[0]?.at?.getTime();
    expect(await lastUsed()).toBeUndefined();
    await product(token);
    const first = await lastUsed();
    expect(first).toBe(kit.http.h.clock.now().getTime());
    kit.http.h.clock.advance(59_000);
    await product(token);
    expect(await lastUsed()).toBe(first);
    kit.http.h.clock.advance(2000);
    await product(token);
    expect(await lastUsed()).toBe(kit.http.h.clock.now().getTime());
  });

  it('is audited as the key, on a read as well as a write, and never as the owner', async () => {
    const { token, id } = await kit.key(shop, ['read_products']);
    await product(token);
    await kit.call({ method: 'PATCH', url: `${shop.base}/catalog/products/${shop.productId}`, token, body: { titleEn: 'no' } });
    const lines = await kit.rows<{ actor_kind: string; actor_id: string; action: string; outcome: string }>('SELECT actor_kind, actor_id, action, outcome FROM audit_log WHERE actor_id = $1 ORDER BY action', [id]);
    expect(lines.map((l) => [l.actor_kind, l.action.split(' ')[0], l.outcome])).toEqual([
      ['api_key', 'GET', 'ok'],
      ['api_key', 'PATCH', 'denied'],
    ]);
  });

  it('does not work on the account routes', async () => {
    const { token } = await kit.key(shop, ['read_products']);
    expect((await kit.call({ url: '/v1/stores', token })).status).toBe(401);
  });

  it('does nothing once the store is closed', async () => {
    const own = await kit.shop();
    const { token } = await kit.key(own, ['read_products']);
    expect((await product(token, own)).status).toBe(200);
    // The life cycle's own moves are tested elsewhere: the row is put where a closed store is.
    const client = await kit.http.h.td.admin.connect();
    try {
      await client.query('ALTER TABLE stores DISABLE TRIGGER USER');
      await client.query("UPDATE stores SET status = 'closed', closed_at = now() WHERE id = $1", [own.merchant.storeId]);
      await client.query('ALTER TABLE stores ENABLE TRIGGER USER');
    } finally {
      client.release();
    }
    expect((await product(token, own)).status).toBe(401);
  });
});
