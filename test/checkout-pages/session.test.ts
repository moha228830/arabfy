// The checkout session (spec 10.2): the store host's form makes a single-use session and sends the
// shopper to the checkout host; only that host serves the page; a token that is unknown, expired or
// used shows a 404 page. The token is kept as its hash.
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foreignKeyProblems, isolationProblems } from '../support/catalog-scan.ts';
import { CHECKOUT_HOST, HOUR_MS, formFor, keyOf, sessionHash, startPages, type Pages, type Shop } from './kit.ts';

let kit: Pages;
let shop: Shop;

beforeAll(async () => {
  kit = await startPages();
  shop = await kit.shop();
});
afterAll(async () => {
  await kit.close();
});

function tokenOf(path: string): string {
  return path.slice('/c/'.length);
}

describe('POST /checkout on the store host', () => {
  it('makes one session with a 128-bit token and sends the shopper to the checkout host', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    expect(tokenOf(path)).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  });

  it('keeps the SHA-256 of the token and never the token', async () => {
    const token = tokenOf(await kit.checkout(shop, await kit.cart(shop)));
    const admin = kit.rig.catalog.stores.td.admin;
    const byHash = await admin.query('SELECT 1 FROM checkout_sessions WHERE token_hash = $1', [sessionHash(token)]);
    expect(byHash.rowCount).toBe(1);
    const leaked = await admin.query("SELECT 1 FROM checkout_sessions WHERE to_jsonb(checkout_sessions)::text LIKE '%' || $1 || '%'", [token]);
    expect(leaked.rowCount).toBe(0);
  });

  it('sends an empty cart, and a request with no cart cookie, back to /cart', async () => {
    const none = await kit.post(shop.host, '/checkout', {});
    expect(none.statusCode).toBe(303);
    expect(none.headers['location']).toBe('/cart');
    const emptied = await kit.rig.service.addToCart({ subdomain: shop.subdomain, token: undefined, variantId: shop.variant.variantId, quantity: 1 });
    await kit.rig.service.changeCart({ subdomain: shop.subdomain, token: emptied.token, line: 1, quantity: 0 });
    const reply = await kit.post(shop.host, '/checkout', {}, { headers: { cookie: `__Host-cart=${emptied.token ?? ''}` } });
    expect(reply.headers['location']).toBe('/cart');
  });

  it('refuses a form posted from another site, like the cart does', async () => {
    const reply = await kit.post(shop.host, '/checkout', {}, { headers: { origin: 'https://evil.example', cookie: `__Host-cart=${await kit.cart(shop)}` } });
    expect(reply.statusCode).toBe(403);
  });

  it('is not served on the checkout host', async () => {
    const reply = await kit.post(CHECKOUT_HOST, '/checkout', {});
    expect(reply.statusCode).toBe(404);
  });

  it('replaces the open session of the same cart: the older link stops working', async () => {
    const cart = await kit.cart(shop);
    const first = await kit.checkout(shop, cart);
    const second = await kit.checkout(shop, cart);
    expect(second).not.toBe(first);
    expect((await kit.get(CHECKOUT_HOST, first)).statusCode).toBe(404);
    expect((await kit.get(CHECKOUT_HOST, second)).statusCode).toBe(200);
  });
});

describe('GET /c/:token', () => {
  it('shows the page on the checkout host with the strict headers (spec 17)', async () => {
    const reply = await kit.get(CHECKOUT_HOST, await kit.checkout(shop, await kit.cart(shop, 2)));
    expect(reply.statusCode).toBe(200);
    const csp = String(reply.headers['content-security-policy']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain('http://media.stores.localhost');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toMatch(/script-src/u);
    expect(reply.headers['referrer-policy']).toBe('no-referrer');
    expect(reply.headers['cache-control']).toBe('no-store');
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(reply.body).not.toMatch(/<script/iu);
    expect(reply.body).not.toMatch(/\sstyle=|\son\w+=/iu);
    expect(reply.headers['set-cookie']).toBeUndefined();
  });

  it('shows the cart lines and the totals the server computes, in Arabic by default and English on request', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop, 2));
    const ar = await kit.get(CHECKOUT_HOST, path);
    expect(ar.body).toContain('dir="rtl"');
    expect(ar.body).toContain('قميص');
    expect(ar.body).toContain('90.00');
    expect(ar.body).toContain('10.00');
    const en = await kit.get(CHECKOUT_HOST, path, { 'accept-language': 'en' });
    expect(en.body).toContain('dir="ltr"');
    expect(en.body).toContain('Shirt');
    expect(en.body).toContain('Riyadh');
  });

  it('is a 404 page for a token nobody has, and for a token on a store host or the platform host', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    expect((await kit.get(CHECKOUT_HOST, `/c/${randomBytes(16).toString('base64url')}`)).statusCode).toBe(404);
    for (const host of [shop.host, 'arabfy.localhost', 'admin.arabfy.localhost', 'media.stores.localhost']) {
      const reply = await kit.get(host, path);
      expect(reply.statusCode, host).toBe(404);
      expect(reply.body, host).not.toContain('idempotency_key');
    }
  });

  it('is a 404 page once the session has expired (two hours)', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    kit.rig.clock.advance(2 * HOUR_MS - 1000);
    expect((await kit.get(CHECKOUT_HOST, path)).statusCode).toBe(200);
    kit.rig.clock.advance(2000);
    const reply = await kit.get(CHECKOUT_HOST, path);
    expect(reply.statusCode).toBe(404);
    expect(reply.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('is a 404 page once the session made its order, and a second key cannot make another', async () => {
    const path = await kit.checkout(shop, await kit.cart(shop));
    const key = keyOf((await kit.get(CHECKOUT_HOST, path)).body);
    const placed = await kit.post(CHECKOUT_HOST, path, formFor(shop, key));
    expect(placed.statusCode).toBe(303);
    expect((await kit.get(CHECKOUT_HOST, path)).statusCode).toBe(404);
    const before = await kit.orderCount(shop);
    const other = await kit.post(CHECKOUT_HOST, path, formFor(shop, 'another-key-0123456789'));
    expect(other.statusCode).toBe(404);
    expect(await kit.orderCount(shop)).toBe(before);
  });

  it('shows another store nothing of this one: the page lists only the lines of its own session', async () => {
    const other = await kit.shop();
    const mine = await kit.get(CHECKOUT_HOST, await kit.checkout(shop, await kit.cart(shop)));
    const theirs = await kit.get(CHECKOUT_HOST, await kit.checkout(other, await kit.cart(other, 3)));
    expect(mine.body).not.toContain(other.variant.variantId);
    expect(theirs.body).not.toContain(shop.variant.variantId);
  });
});


const admin = (): Pool => kit.rig.catalog.stores.td.admin;

describe('migration 0019', () => {
  it('leaves checkout_sessions with forced row level security, a policy and keys that carry the store (TEN-1, TEN-3, TEN-7)', async () => {
    expect(await isolationProblems(admin())).toEqual([]);
    expect(await foreignKeyProblems(admin())).toEqual([]);
  });

  it('shows a connection with no store no session, and the platform role only the store and the hash', async () => {
    await kit.checkout(shop, await kit.cart(shop));
    const app = await kit.rig.catalog.stores.td.rawPool('arabfy_app').query<{ n: string }>('SELECT count(*) AS n FROM checkout_sessions');
    expect(app.rows[0]?.n).toBe('0');
    const platform = kit.rig.catalog.stores.td.rawPool('arabfy_platform');
    expect((await platform.query('SELECT store_id, token_hash FROM checkout_sessions')).rowCount).toBeGreaterThan(0);
    await expect(platform.query('SELECT form_key FROM checkout_sessions')).rejects.toThrow(/permission denied/u);
    await expect(platform.query('SELECT lines FROM checkout_sessions')).rejects.toThrow(/permission denied/u);
  });
});
