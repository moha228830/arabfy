// KEY-6 and KEY-7 (spec 18.12): the caps on a key, on a store's keys, and on failed key sign-ins, across two instances.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDevKit, type DevKit, type Instance, type Shop } from './kit.ts';

let kit: DevKit;
let shop: Shop;
let second: Instance;
beforeAll(async () => {
  kit = await createDevKit();
  shop = await kit.shop();
  second = await kit.instance();
});
afterAll(async () => {
  await kit.close();
});

const read = (token: string, instance?: Instance, ip?: string) =>
  kit.call({ url: `${shop.base}/catalog/products/${shop.productId}`, token, ...(instance === undefined ? {} : { instance }), ...(ip === undefined ? {} : { ip }) });
const header = (value: unknown): number => Number(value);

/** Each window of its own: the clock of the kit stands still. */
function freshWindow(): void {
  kit.http.h.clock.advance(120_000);
}

describe('the caps', () => {
  it('stop a key at 40 requests in a window, with the budget in every answer', async () => {
    freshWindow();
    const { token } = await kit.key(shop, ['read_products']);
    const first = await read(token);
    expect(first.status).toBe(200);
    expect(first.headers['x-ratelimit-limit']).toBe('40');
    expect(first.headers['x-ratelimit-remaining']).toBe('39');
    expect(first.headers['x-store-ratelimit-remaining']).toBe('119');
    expect(header(first.headers['x-ratelimit-reset'])).toBeGreaterThan(0);
    for (let i = 1; i < 40; i += 1) expect((await read(token)).status).toBe(200);
    const refused = await read(token);
    expect(refused.status).toBe(429);
    expect(header(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(refused.headers['x-ratelimit-remaining']).toBe('0');
    freshWindow();
    expect((await read(token)).status).toBe(200);
  });

  it('stop the keys of a store together at 120', async () => {
    freshWindow();
    const keys = [];
    for (let i = 0; i < 4; i += 1) keys.push(await kit.key(shop, ['read_products']));
    for (const key of keys.slice(0, 3)) for (let i = 0; i < 40; i += 1) expect((await read(key.token)).status).toBe(200);
    const refused = await read(keys[3]?.token ?? '');
    expect(refused.status).toBe(429);
    expect(refused.headers['x-store-ratelimit-remaining']).toBe('0');
  });

  it('hold across two instances, through the shared counter', async () => {
    freshWindow();
    const { token } = await kit.key(shop, ['read_products']);
    for (let i = 0; i < 40; i += 1) expect((await read(token)).status).toBe(200);
    await kit.first.counter.flush();
    // The other instance learns what the first counted when it writes its own first hit.
    await read(token, second);
    await second.counter.flush();
    expect((await read(token, second)).status).toBe(429);
  });

  it('stop an address that keeps failing to sign in, and no other', async () => {
    freshWindow();
    const { token } = await kit.key(shop, ['read_products']);
    const wrong = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;
    for (let i = 0; i < 30; i += 1) expect((await read(wrong, undefined, '203.0.113.7')).status).toBe(401);
    const stopped = await read(wrong, undefined, '203.0.113.7');
    expect(stopped.status).toBe(429);
    expect(header(stopped.headers['retry-after'])).toBeGreaterThan(0);
    expect((await read(token, undefined, '203.0.113.7')).status).toBe(429);
    expect((await read(token, undefined, '203.0.113.8')).status).toBe(200);
  });
});
