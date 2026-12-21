// ORD-16 counts the shopper's address, and the address is the connection's unless TRUST_PROXY names the proxy in
// front of the server (then the proxy's X-Forwarded-For). Without it a header changes nothing; with it, shoppers
// behind one proxy are told apart by their own addresses instead of all sharing the proxy's.
import { afterAll, describe, expect, it } from 'vitest';
import { freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

const PROXY = '10.99.0.1';
const opened: Pages[] = [];
afterAll(async () => {
  for (const kit of opened) await kit.close();
});

async function room(trustProxy: readonly string[] | undefined): Promise<{ kit: Pages; shop: Shop }> {
  const kit = await startPages(trustProxy === undefined ? {} : { trustProxy });
  opened.push(kit);
  const shop = await kit.shop({ stock: 80 });
  await kit.rig.catalog.stores.td.admin.query('INSERT INTO order_settings (store_id, auto_confirm) VALUES ($1, true) ON CONFLICT (store_id) DO UPDATE SET auto_confirm = true', [shop.storeId]);
  return { kit, shop };
}

async function orderVia(kit: Pages, shop: Shop, forwarded: string): Promise<number> {
  const path = await kit.checkout(shop, await kit.cart(shop));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  const reply = await kit.post(CHECKOUT_HOST, path, formFor(shop, key, { phone: freshPhone() }), { ip: PROXY, headers: { 'x-forwarded-for': forwarded } });
  return reply.statusCode;
}

// The ceiling is thirty an hour per address: the thirty-first order of one address is the refusal.
async function thirtyOne(kit: Pages, shop: Shop, address: (i: number) => string): Promise<number[]> {
  const codes: number[] = [];
  for (let i = 0; i < 31; i += 1) codes.push(await orderVia(kit, shop, address(i)));
  return codes;
}

describe('the address behind a proxy', () => {
  it('is the proxy\'s own address when TRUST_PROXY is off: a forged header does not escape the ceiling', async () => {
    const { kit, shop } = await room(undefined);
    const codes = await thirtyOne(kit, shop, (i) => `203.0.113.${String(i + 1)}`);
    expect(codes.slice(0, 30).every((c) => c === 303)).toBe(true);
    expect(codes[30]).toBe(429);
  }, 120_000);

  it('is the one the trusted proxy forwards: shoppers behind it are not counted as one', async () => {
    const { kit, shop } = await room([PROXY]);
    const codes = await thirtyOne(kit, shop, (i) => `203.0.113.${String(i + 1)}`);
    expect(codes.every((c) => c === 303)).toBe(true);
  }, 120_000);

  it('still counts one forwarded address as one, with TRUST_PROXY on', async () => {
    const { kit, shop } = await room([PROXY]);
    const codes = await thirtyOne(kit, shop, () => '203.0.113.7');
    expect(codes[30]).toBe(429);
  }, 120_000);
});
