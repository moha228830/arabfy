// The tracking page (spec 10.4): the state, the lines and the zone, never the full address or the phone;
// a lookup by number and phone answers every miss with the same words and is rate limited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRACKING_LIMIT } from '../../src/modules/orders/application/shopper.ts';
import { freshPhone } from '../orders/kit.ts';
import { CHECKOUT_HOST, formFor, keyOf, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

/** The sentence the page shows above the form. */
const said = (html: string): string | undefined => /<p class="error" role="alert">([^<]*)<\/p>/u.exec(html)?.[1];

interface Placed {
  readonly tracking: string;
  readonly phone: string;
  readonly number: number;
}

async function place(target: Shop): Promise<Placed> {
  const path = await kit.checkout(target, await kit.cart(target));
  const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
  const phone = freshPhone();
  const reply = await kit.post(CHECKOUT_HOST, path, formFor(target, key, { phone }));
  const r = await kit.rig.catalog.stores.td.admin.query<{ number: string }>('SELECT number::text FROM orders WHERE store_id = $1 ORDER BY number DESC LIMIT 1', [target.storeId]);
  return { tracking: String(reply.headers['location']), phone, number: Number(r.rows[0]?.number) };
}

describe('GET /o/:store/:token', () => {
  it('shows the state, the lines and the zone, and hides the address and the phone', async () => {
    const placed = await place(shop);
    const reply = await kit.get(CHECKOUT_HOST, placed.tracking, { 'accept-language': 'en' });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toContain(`#${placed.number}`);
    expect(reply.body).toContain('Shirt');
    expect(reply.body).toContain('Riyadh');
    expect(reply.body).toContain('Waiting');
    expect(reply.body).not.toContain('Secret Street');
    expect(reply.body).not.toContain('Block 4');
    expect(reply.body).not.toContain(placed.phone.slice(2));
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(reply.headers['referrer-policy']).toBe('no-referrer');
    expect(String(reply.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
  });

  it('is a 404 page for a token that is wrong, belongs to another store, or is asked on another host', async () => {
    const placed = await place(shop);
    const other = await kit.shop();
    const token = placed.tracking.split('/').at(-1) ?? '';
    expect((await kit.get(CHECKOUT_HOST, `/o/${shop.subdomain}/${'A'.repeat(22)}`)).statusCode).toBe(404);
    expect((await kit.get(CHECKOUT_HOST, `/o/${other.subdomain}/${token}`)).statusCode).toBe(404);
    expect((await kit.get(CHECKOUT_HOST, `/o/no-such-shop/${token}`)).statusCode).toBe(404);
    expect((await kit.get(shop.host, placed.tracking)).statusCode).toBe(404);
  });
});

describe('/track/:store, by order number and phone', () => {
  it('finds the order with the right number and phone, writing the phone as the shopper types it', async () => {
    const placed = await place(shop);
    const form = await kit.get(CHECKOUT_HOST, `/track/${shop.subdomain}`);
    expect(form.statusCode).toBe(200);
    const reply = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}`, { number: String(placed.number), phone: placed.phone });
    expect(reply.statusCode).toBe(200);
    expect(reply.body).toContain('قميص');
    expect(reply.body).not.toContain('Secret Street');
  });

  it('answers a wrong number and a wrong phone with the same status and the same words', async () => {
    const placed = await place(shop);
    const wrongNumber = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}`, { number: String(placed.number + 50), phone: placed.phone }, { ip: '10.1.1.1' });
    const wrongPhone = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}`, { number: String(placed.number), phone: freshPhone() }, { ip: '10.1.1.2' });
    expect(wrongNumber.statusCode).toBe(404);
    expect(wrongPhone.statusCode).toBe(404);
    expect(wrongNumber.body).toContain('لم نجد طلبًا بهذه البيانات');
    expect(said(wrongPhone.body)).toBe(said(wrongNumber.body));
    expect(said(wrongNumber.body)).toBeDefined();
  });

  it('stops a source that guesses too often, even when its next guess is right', async () => {
    const placed = await place(shop);
    const ip = '10.2.2.2';
    for (let i = 0; i < TRACKING_LIMIT.misses; i += 1) {
      const miss = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}`, { number: String(placed.number + 100 + i), phone: freshPhone() }, { ip });
      expect(miss.statusCode).toBe(404);
    }
    const limited = await kit.post(CHECKOUT_HOST, `/track/${shop.subdomain}`, { number: String(placed.number), phone: placed.phone }, { ip });
    expect(limited.statusCode).toBe(429);
    expect(limited.body).toContain('محاولات كثيرة');
  });

  it('is a 404 page for a store that does not exist or is asked on a store host', async () => {
    expect((await kit.get(CHECKOUT_HOST, '/track/no-such-shop')).statusCode).toBe(404);
    expect((await kit.get(shop.host, `/track/${shop.subdomain}`)).statusCode).toBe(404);
  });
});
