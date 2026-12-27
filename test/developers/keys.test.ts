// KEY-1 and KEY-3 (spec 18.12): what a new key is, what the database keeps of it, and which scopes a key may be given.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { matchesHash, newToken, publicIdOf } from '../../src/modules/developers/domain/keys.ts';
import { createDevKit, MADE_KEY, type DevKit, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

const create = (scopes: readonly string[], extra: object = {}) =>
  kit.call({ method: 'POST', url: `${shop.base}/api-keys`, token: shop.merchant.owner.sessionToken, body: { name: 'till', scopes, ...extra } });
const list = () => kit.call({ url: `${shop.base}/api-keys`, token: shop.merchant.owner.sessionToken });

describe('a new key', () => {
  it('is shown once, and the database keeps only its hash and public id', async () => {
    const made = await create(['read_products']);
    expect(made.status).toBe(201);
    expect(made.headers['cache-control']).toBe('no-store');
    const { token, key } = MADE_KEY.parse(made.body);
    expect(token).toMatch(/^arf_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/u);
    expect(token.slice(4, 20)).toBe(key.publicId);

    const rows = await kit.rows<{ whole: string; hash: Buffer }>('SELECT api_keys::text AS whole, token_hash AS hash FROM api_keys WHERE id = $1', [key.id]);
    expect(rows[0]?.hash.equals(createHash('sha256').update(token).digest())).toBe(true);
    expect(rows[0]?.whole).not.toContain(token.slice(21));

    expect((await list()).text).not.toContain(token.slice(21));
    expect((await list()).text).toContain(key.publicId);
  });

  it('is not kept in the idempotency store, which would show the token again', async () => {
    const send = () => kit.call({ method: 'POST', url: `${shop.base}/api-keys`, token: shop.merchant.owner.sessionToken, body: { name: 'retry', scopes: ['read_orders'] }, headers: { 'idempotency-key': 'same-key-0001' } });
    const first = await send();
    const again = await send();
    expect([first.status, again.status]).toEqual([201, 201]);
    const { token } = MADE_KEY.parse(first.body);
    // Not replayed: the answer was not kept, so the second request made a key of its own.
    expect(MADE_KEY.parse(again.body).token).not.toBe(token);
    const kept = await kit.rows<{ body: string }>("SELECT convert_from(body, 'UTF8') AS body FROM idempotency_keys WHERE body IS NOT NULL");
    expect(kept.map((r) => r.body).join('\n')).not.toContain(token.slice(21));
  });

  it('takes a write scope with its read, and neither staff, studio, payment set-up nor activity log scopes', async () => {
    const made = await create(['write_products']);
    expect(MADE_KEY.parse(made.body).key.scopes).toEqual(['read_products', 'write_products']);
    for (const scope of ['read_staff', 'write_staff', 'read_studio', 'write_studio', 'write_payments', 'read_activity', 'read_everything']) {
      expect((await create([scope])).status, scope).toBe(400);
    }
    expect((await create([])).status).toBe(400);
    expect((await create(['read_orders'], { expiresAt: '2000-01-01T00:00:00Z' })).status).toBe(400);
  });
});

describe('the lookup', () => {
  it('compares the whole hash, whichever byte differs', () => {
    const made = newToken();
    expect(publicIdOf(made.token)).toBe(made.publicId);
    expect(matchesHash(made.token, made.hash)).toBe(true);
    expect(matchesHash(`${made.token.slice(0, -1)}${made.token.endsWith('A') ? 'B' : 'A'}`, made.hash)).toBe(false);
    expect(matchesHash(made.token, made.hash.subarray(0, 31))).toBe(false);
    expect(publicIdOf('arf_short_x')).toBeUndefined();
  });
});
