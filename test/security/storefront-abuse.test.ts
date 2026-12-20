// The internal security review of the stores' listener (spec 17): what a hostile visitor or a hostile theme's visitor can
// make it do across stores and across hosts. The real program, real sockets. Every case is an attack and its answer is
// "nothing happens": no other store's cart, order, preview or page, no markup the visitor typed, no file outside the folder.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootProgram, type Answer, type Program, type Shop } from './program-kit.ts';

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };
let p: Program;
let a: Shop;
let b: Shop;
let checkoutHost = '';

beforeAll(async () => {
  p = await bootProgram({ scheme: 'http' });
  a = await p.shop();
  b = await p.shop();
  checkoutHost = `checkout.${p.domains.stores}`;
}, 120_000);
afterAll(async () => {
  await p.stop();
});

const send = (host: string, path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Answer> =>
  p.send({ host, path, ...(init.method === undefined ? {} : { method: init.method }), ...(init.body === undefined ? {} : { body: init.body }), headers: { ...(init.method === 'POST' ? FORM : {}), ...init.headers } });

async function cartCookie(shop: Shop): Promise<string> {
  const added = await send(shop.host, '/cart/add', { method: 'POST', body: `id=${shop.variantId}&quantity=1` });
  const raw = added.headers['set-cookie'];
  return /__Host-cart=([^;]+)/u.exec(Array.isArray(raw) ? raw.join(',') : (raw ?? ''))?.[1] ?? '';
}

async function placedOrderPath(shop: Shop): Promise<string> {
  const cart = await cartCookie(shop);
  const started = await send(shop.host, '/checkout', { method: 'POST', body: '', headers: { cookie: `__Host-cart=${cart}` } });
  const session = new URL(String(started.headers['location'])).pathname;
  const page = await send(checkoutHost, session);
  const key = /name="idempotency_key" value="([^"]+)"/u.exec(page.body)?.[1] ?? '';
  const body = new URLSearchParams({ idempotency_key: key, name: 'Sara', phone: '0522233344', city: 'Riyadh', line1: 'Street 1', zone_id: shop.zoneId, payment_method: 'cod' }).toString();
  const placed = await send(checkoutHost, session, { method: 'POST', body });
  return new URL(String(placed.headers['location']), 'http://x').pathname;
}

describe('markup a visitor types comes back as text', () => {
  it('on the checkout page, whatever field it was typed in, after a refusal', async () => {
    const cart = await cartCookie(a);
    const started = await send(a.host, '/checkout', { method: 'POST', body: '', headers: { cookie: `__Host-cart=${cart}` } });
    const session = new URL(String(started.headers['location'])).pathname;
    const attack = '"><img src=x onerror=alert(1)><script>alert(2)</script>\'';
    const body = new URLSearchParams({ idempotency_key: 'k-0123456789abcdef', name: attack, phone: attack, email: attack, city: attack, line1: attack, line2: attack, notes: attack, zone_id: attack, payment_method: attack, coupon: attack, seen_total: attack }).toString();
    const answer = await send(checkoutHost, session, { method: 'POST', body });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    for (const raw of ['<img src=x', '<script>alert', 'onerror=alert(1)>']) expect(answer.body).not.toContain(raw);
    expect(answer.body).not.toMatch(/value="[^"]*"[^>]*onerror/iu);
  });

  it('on the tracking form after a miss', async () => {
    const attack = '"><img src=x onerror=alert(1)>';
    const answer = await send(checkoutHost, `/track/${a.subdomain}`, { method: 'POST', body: new URLSearchParams({ number: attack, phone: attack }).toString() });
    expect(answer.body).not.toContain('<img src=x');
    expect(answer.body).not.toMatch(/value="[^"]*"[^>]*onerror/iu);
  });

  it('in the engine\'s own pages: a path or a query is never printed raw', async () => {
    for (const path of ['/<img src=x onerror=alert(1)>', '/products/<script>alert(1)</script>', '/pages/%3Cscript%3Ealert(1)%3C%2Fscript%3E', '/?q=<script>alert(1)</script>']) {
      const answer = await send(a.host, encodeURI(path));
      expect(answer.body, path).not.toContain('<script>alert');
      expect(answer.body, path).not.toContain('<img src=x');
    }
  });
});

describe('a hostile Host header reaches no store it does not name', () => {
  it.each([
    ['a suffix after the stores domain', (s: string, d: string) => `${s}.${d}.evil.example`],
    ['a store under another label', (s: string, d: string) => `evil.${s}.${d}`],
    ['a host with a user part', (s: string, d: string) => `evil.example@${s}.${d}`],
    ['a host with a path', (s: string, d: string) => `${s}.${d}/evil`],
    ['a host with a nul', (s: string, d: string) => `${s}.${d}%00.evil.example`],
    ['a bare ip', () => '127.0.0.1'],
    ['an empty host', () => ''],
  ])('%s', async (_name, host) => {
    const answer = await send(host(a.subdomain, p.domains.stores), '/');
    expect(answer.body).not.toContain(a.subdomain);
    expect(answer.body).not.toContain('<main id="main"');
  });

  it('takes a store at any case, with a port or a final dot, and no other thing', async () => {
    for (const host of [a.host.toUpperCase(), `${a.host}:8081`, `${a.host}.`]) expect((await send(host, '/')).status, host).toBe(200);
  });

  it('does not let a forwarding header name the store or the visitor', async () => {
    const answer = await send(p.domains.platform, '/', { headers: { 'x-forwarded-host': a.host, forwarded: `host=${a.host}`, 'x-forwarded-for': '203.0.113.9' } });
    expect(answer.body).not.toContain('<main id="main"');
  });
});

describe('one store\'s secrets are no key to another store', () => {
  it('a cart cookie of one store shows nothing of its cart in another', async () => {
    const cart = await cartCookie(a);
    const asJson = await send(b.host, '/cart.json', { headers: { cookie: `__Host-cart=${cart}` } });
    expect(asJson.status).toBeLessThan(500);
    expect(asJson.body).not.toContain(a.variantId);
    const page = await send(b.host, '/cart', { headers: { cookie: `__Host-cart=${cart}` } });
    expect(page.body).not.toContain(a.variantId);
    const started = await send(b.host, '/checkout', { method: 'POST', body: '', headers: { cookie: `__Host-cart=${cart}` } });
    expect(String(started.headers['location'])).toBe('/cart');
  });

  it('an order\'s tracking link of one store opens nothing under another store\'s name', async () => {
    const path = await placedOrderPath(a);
    expect(path).toMatch(new RegExp(`^/o/${a.subdomain}/`, 'u'));
    expect((await send(checkoutHost, path)).status).toBe(200);
    const token = path.split('/').at(-1) ?? '';
    const foreign = await send(checkoutHost, `/o/${b.subdomain}/${token}`);
    expect(foreign.status).toBe(404);
    expect(foreign.body).not.toContain('Sara');
  });

  it('a preview token of one store shows no draft on the host of another', async () => {
    const answer = await send(`${'a'.repeat(20)}--${b.subdomain}.${p.domains.stores}`, '/');
    expect(answer.status).toBe(404);
  });

  it('a checkout session of one store is read on the checkout host only, and only once the cart made it', async () => {
    const cart = await cartCookie(a);
    const started = await send(a.host, '/checkout', { method: 'POST', body: '', headers: { cookie: `__Host-cart=${cart}` } });
    const session = new URL(String(started.headers['location'])).pathname;
    for (const host of [a.host, b.host, p.domains.platform, `media.${p.domains.stores}`]) expect((await send(host, session)).body, host).not.toContain('idempotency_key');
  });
});

describe('a path walks no further than its folder', () => {
  it.each(['/_fonts/..%2f..%2fpackage.json', '/_fonts/%2e%2e/%2e%2e/package.json', '/_fonts/../../package.json', '/_fonts/a.css%00.woff2', '/_fonts/%5c..%5cpackage.json', '/_fonts/.woff2', '/_fonts/-.css'])('%s', async (path) => {
    const answer = await send(a.host, path);
    expect(answer.status).toBe(404);
    expect(answer.body).not.toContain('"name"');
  });

  it.each(['/assets/x/..%2f..%2fpackage.json', '/assets/x/../../package.json', '/assets/%2e%2e/%2e%2e/package.json'])('%s', async (path) => {
    const answer = await send(a.host, path);
    expect(answer.body).not.toContain('"name"');
    expect(answer.status).toBe(404);
  });

  it.each(['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/etc/passwd', '/STORE/..%2f..%2fpackage.json', '/STORE/STORE.jpg/../x'])('on the media host, %s', async (path) => {
    const answer = await send(`media.${p.domains.stores}`, path.replaceAll('STORE', a.storeId));
    expect(answer.status).toBe(404);
    expect(answer.headers['set-cookie']).toBeUndefined();
  });
});
