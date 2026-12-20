// The per-address caps on the heavy routes (spec 16, fair use): search, the cart's doors, the
// checkout, tracking, the store's forms and signing in. One address that goes past its cap is
// told to wait (429 and Retry-After); everyone else, and the same address on another route, is not.
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { APP_IP_RULES, IP_WINDOW_MS, STOREFRONT_IP_RULES } from '../../src/compose/fair-use.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { createSharedCounter } from '../../src/kernel/fair-use.ts';
import { installRouteLimits, type RouteLimit } from '../../src/kernel/http/route-limits.ts';

const START = new Date('2030-01-01T00:00:10.000Z');

async function appWith(rules: readonly RouteLimit[], paths: readonly (readonly [string, string])[]): Promise<{ app: FastifyInstance; clock: ReturnType<typeof createFixedClock> }> {
  const clock = createFixedClock(START);
  const app = Fastify({ logger: false });
  installRouteLimits(app, { counter: createSharedCounter({ clock }), rules });
  for (const [method, path] of paths) app.route({ method, url: path, handler: (_request, reply) => reply.send('ok') });
  await app.ready();
  return { app, clock };
}

const call = (app: FastifyInstance, method: 'GET' | 'POST', url: string, ip: string) =>
  app.inject({ method, url, remoteAddress: ip });

describe('installRouteLimits', () => {
  const rules: readonly RouteLimit[] = [{ name: 'search', methods: ['GET'], path: /^\/search$/u, limit: 3, windowMs: 60_000 }];

  it('answers 429 with Retry-After past the cap, for that address only', async () => {
    const { app } = await appWith(rules, [['GET', '/search'], ['GET', '/other']]);
    for (let i = 0; i < 3; i += 1) expect((await call(app, 'GET', '/search?q=a', '10.0.0.1')).statusCode).toBe(200);
    const refused = await call(app, 'GET', '/search?q=a', '10.0.0.1');
    expect(refused.statusCode).toBe(429);
    expect(Number(refused.headers['retry-after'])).toBe(50);
    expect(refused.headers['cache-control']).toBe('private, no-store');
    expect((await call(app, 'GET', '/search', '10.0.0.2')).statusCode).toBe(200);
    // A route no rule names is not counted.
    for (let i = 0; i < 10; i += 1) expect((await call(app, 'GET', '/other', '10.0.0.1')).statusCode).toBe(200);
    await app.close();
  });

  it('lets the address back in when its window is over', async () => {
    const { app, clock } = await appWith(rules, [['GET', '/search']]);
    for (let i = 0; i < 4; i += 1) await call(app, 'GET', '/search', '10.0.0.1');
    expect((await call(app, 'GET', '/search', '10.0.0.1')).statusCode).toBe(429);
    clock.advance(50_000);
    expect((await call(app, 'GET', '/search', '10.0.0.1')).statusCode).toBe(200);
    await app.close();
  });

  it('counts a method the rule does not name for nothing', async () => {
    const { app } = await appWith(rules, [['GET', '/search'], ['POST', '/search']]);
    for (let i = 0; i < 10; i += 1) expect((await call(app, 'POST', '/search', '10.0.0.1')).statusCode).toBe(200);
    await app.close();
  });
});

describe('the routes of the program', () => {
  const storefront: readonly (readonly ['GET' | 'POST', string])[] = [
    ['GET', '/search?q=oud'],
    ['POST', '/cart/add'],
    ['POST', '/cart/change'],
    ['POST', '/cart/update'],
    ['POST', '/checkout'],
    ['POST', '/c/abcdef'],
    ['GET', '/track/shop'],
    ['POST', '/track/shop'],
    ['GET', '/o/shop/token'],
    ['POST', '/contact'],
    ['POST', '/newsletter'],
  ];

  it.each(storefront)('%s %s on the store hosts has a cap', async (method, url) => {
    const rule = STOREFRONT_IP_RULES.find((r) => r.methods.includes(method) && r.path.test(url.split('?')[0] ?? ''));
    expect(rule, `${method} ${url}`).toBeDefined();
    const path = url.split('?')[0] ?? url;
    const { app } = await appWith(STOREFRONT_IP_RULES, [[method, path]]);
    const limit = rule?.limit ?? 0;
    for (let i = 0; i < limit; i += 1) expect((await call(app, method, url, '10.1.1.1')).statusCode, `${method} ${url} #${String(i)}`).toBe(200);
    expect((await call(app, method, url, '10.1.1.1')).statusCode).toBe(429);
    expect((await call(app, method, url, '10.1.1.2')).statusCode).toBe(200);
    await app.close();
  });

  it('a page, a theme file and a font are not capped per address: the store\'s own cap and the cache are theirs', () => {
    for (const path of ['/', '/products/oud', '/collections/all', '/assets/v1/theme.css', '/_fonts/a.woff2', '/cart', '/cart.json']) {
      expect(STOREFRONT_IP_RULES.some((r) => r.methods.includes('GET') && r.path.test(path)), path).toBe(false);
    }
  });

  it.each(['/api/auth/login', '/api/auth/register', '/api/auth/recover', '/v1/admin/login'])('POST %s on the application server has a cap', (url) => {
    expect(APP_IP_RULES.some((r) => r.methods.includes('POST') && r.path.test(url)), url).toBe(true);
  });

  it('every cap is generous to a real person and a number that fits its window', () => {
    for (const rule of [...STOREFRONT_IP_RULES, ...APP_IP_RULES]) {
      expect(rule.limit, rule.name).toBeGreaterThanOrEqual(10);
      expect(rule.windowMs, rule.name).toBe(IP_WINDOW_MS);
    }
  });
});
