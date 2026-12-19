// SEC-7 and the §21 assumption, in real Chromium. Run in the `browser` service.
// Hosts are `*.localhost`: Chromium resolves them itself; the server answers
// them all on one port and tells them apart by the Host header.
//
// Real result (Chromium 131, Playwright 1.49.1): over plain http a `__Host-`
// cookie is NOT stored, even though a plain `Secure` cookie is. So the spec's
// fallback applies: local development runs over HTTPS with a local certificate.
// The first describe pins that behaviour; SEC-7 runs over HTTPS.

import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHostsServer } from '../support/hosts-server.ts';
import type { HostsServer } from '../support/hosts-server.ts';

const platform = 'arabfy.localhost';
const stores = 'stores.localhost';
const adminHost = `admin.${platform}`;
const shopA = `shopa.${stores}`;
const shopB = `shopb.${stores}`;
const checkout = `checkout.${stores}`;

let httpServer: HostsServer;
let httpsServer: HostsServer;
let browser: Browser;
let context: BrowserContext;
let page: Page;

const urlOf = (server: HostsServer, host: string, path = '/'): string => `${server.scheme}://${host}:${server.port}${path}`;

beforeAll(async () => {
  httpServer = await startHostsServer({ scheme: 'http', platformDomain: platform, storesDomain: stores });
  httpsServer = await startHostsServer({ scheme: 'https', platformDomain: platform, storesDomain: stores });
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser.close();
  await httpServer.close();
  await httpsServer.close();
});

beforeEach(async () => {
  httpServer.reset();
  httpsServer.reset();
  context = await browser.newContext({ ignoreHTTPSErrors: true });
  page = await context.newPage();
});

interface StoredCookie {
  readonly name: string;
  readonly domain: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: string;
}

async function stored(): Promise<StoredCookie[]> {
  return (await context.cookies()).map((c) => ({
    name: c.name,
    domain: c.domain,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
  }));
}

const whoSchema = z.object({
  kind: z.string(),
  cookieNames: z.array(z.string()),
  authenticated: z.boolean(),
  cartValue: z.string().nullable(),
});
type Who = z.infer<typeof whoSchema>;

async function whoami(server: HostsServer, host: string): Promise<Who> {
  await page.goto(urlOf(server, host, '/whoami'));
  return whoSchema.parse(JSON.parse(await page.innerText('body')));
}

// Only `__Host-` names are ever trusted by the system, so those are what a
// planted cookie has to get past. Unprefixed names are reported separately.
const trusted = (who: Who): string[] => who.cookieNames.filter((name) => name.startsWith('__Host-'));

describe('§21 assumption: Chromium on *.localhost, http versus https', () => {
  it('REAL RESULT: a __Host- cookie from the server is not stored over http, a plain Secure one is', async () => {
    for (const host of [adminHost, platform, 'localhost']) {
      await context.clearCookies();
      await page.goto(urlOf(httpServer, host, '/probe'));
      const names = (await stored()).map((c) => c.name).toSorted();
      console.log(`http  ${host.padEnd(24)} stored: ${JSON.stringify(names)}`);
      expect(names, host).toEqual(['plain', 'plain_secure']);
    }
  });

  it('REAL RESULT: the same __Host- cookie is stored over https, host-only, Secure and HttpOnly', async () => {
    await page.goto(urlOf(httpsServer, adminHost, '/probe'));
    const cookies = await stored();
    console.log('https stored:', JSON.stringify(cookies));
    const probe = cookies.find((c) => c.name === '__Host-probe');
    expect(probe).toMatchObject({ domain: adminHost, secure: true, httpOnly: true, sameSite: 'Strict' });
    expect(cookies.some((c) => c.name === '__Host-nosecure')).toBe(false);
  });

  it('REAL RESULT: arabfy.localhost and stores.localhost are different sites; two stores share one', async () => {
    await page.goto(urlOf(httpsServer, shopA));
    await page.evaluate(
      async (targets) => {
        for (const target of targets) await fetch(target, { mode: 'no-cors' });
      },
      [urlOf(httpsServer, adminHost, '/whoami'), urlOf(httpsServer, checkout, '/whoami'), urlOf(httpsServer, shopB, '/whoami')],
    );
    const site = (kind: string): string | undefined =>
      httpsServer.requests.find((r) => r.kind === kind && r.path === '/whoami')?.secFetchSite;
    const seen = { admin: site('admin'), checkout: site('checkout'), shopb: site('store') };
    console.log('Sec-Fetch-Site seen from shopa.stores.localhost:', JSON.stringify(seen));
    expect(seen).toEqual({ admin: 'cross-site', checkout: 'same-site', shopb: 'same-site' });
  });
});

describe('SEC-7 (over https): script on a store host cannot plant or use cookies elsewhere', () => {
  const attempts = [
    '__Host-admin_session=evil; Path=/',
    '__Host-admin_session=evil; Path=/; Secure',
    '__Host-admin_session=evil; Path=/; Secure; Domain=localhost',
    '__Host-admin_session=evil; Path=/; Secure; Domain=.localhost',
    '__Host-admin_session=evil; Path=/; Secure; Domain=stores.localhost',
    '__Host-admin_session=evil; Path=/; Secure; Domain=arabfy.localhost',
    '__Host-admin_session=evil; Path=/; Secure; Domain=admin.arabfy.localhost',
    '__Host-admin_session=evil; Path=/; Domain=arabfy.localhost',
    'admin_session=evil; Path=/; Secure; Domain=localhost',
    'admin_session=evil; Path=/; Secure; Domain=.localhost',
    'admin_session=evil; Path=/; Secure; Domain=arabfy.localhost',
    'admin_session=evil; Path=/; Secure; Domain=admin.arabfy.localhost',
    'admin_session=evil; Path=/; Secure; Domain=stores.localhost',
    '__Host-cart=evil; Path=/; Secure; Domain=checkout.stores.localhost',
    '__Host-checkout_session=evil; Path=/; Secure; Domain=stores.localhost',
  ];

  async function plant(): Promise<void> {
    await page.goto(urlOf(httpsServer, shopA));
    await page.evaluate((list) => {
      for (const attempt of list) document.cookie = attempt;
    }, attempts);
  }

  it('stores nothing for the platform or admin domain, and no __Host- cookie off its own host', async () => {
    await plant();
    const cookies = await stored();
    console.log('after planting on shopa:', JSON.stringify(cookies));
    // Domain=localhost / .localhost / arabfy.localhost / admin.arabfy.localhost never stick.
    for (const cookie of cookies) expect([shopA, `.${stores}`], JSON.stringify(cookie)).toContain(cookie.domain);
    // A prefixed cookie can only ever be host-only on the page's own host.
    for (const cookie of cookies.filter((c) => c.name.startsWith('__Host-'))) expect(cookie.domain).toBe(shopA);
    // The one thing that sticks is an unprefixed cookie on the stores domain;
    // the system reads only `__Host-` names, so it is inert. This is why every
    // cookie carries the prefix.
    expect(cookies.filter((c) => c.domain === `.${stores}`).map((c) => c.name)).toEqual(['admin_session']);
  });

  it('never lets the admin host see a planted cookie or answer as authenticated', async () => {
    // A real admin session exists in this browser, so there is something to steal.
    await page.goto(urlOf(httpsServer, adminHost, '/login'));
    expect((await stored()).map((c) => c.name).toSorted()).toEqual(['__Host-admin_csrf', '__Host-admin_session']);
    await plant();
    httpsServer.reset();

    await page.goto(urlOf(httpsServer, shopA));
    await page.evaluate(
      async (targets) => {
        for (const target of targets) await fetch(target, { mode: 'no-cors', credentials: 'include' });
      },
      [
        urlOf(httpsServer, adminHost, '/whoami'),
        urlOf(httpsServer, adminHost, '/'),
        urlOf(httpsServer, platform, '/whoami'),
        urlOf(httpsServer, checkout, '/whoami'),
      ],
    );
    const fromShop = httpsServer.requests.filter((r) => r.referer?.startsWith(urlOf(httpsServer, shopA)) === true);
    expect(fromShop.length).toBe(4);
    for (const request of fromShop) {
      const label = `${request.kind} ${request.path}`;
      expect(request.authenticated, label).toBe(false);
      expect(request.cookieHeader ?? '', label).not.toContain('__Host-');
      if (request.kind === 'admin' || request.kind === 'platform') expect(request.cookieHeader, label).toBeUndefined();
    }

    // Visiting the admin host directly: only its own cookies, and the planted value is nowhere.
    httpsServer.reset();
    const own = await whoami(httpsServer, adminHost);
    expect(own.cookieNames).toEqual(['__Host-admin_csrf', '__Host-admin_session']);
    expect(own.authenticated).toBe(true);
    for (const request of httpsServer.requests) expect(request.cookieHeader ?? '').not.toContain('evil');
  });

  it('never lets platform, admin, checkout or another store see a planted __Host- cookie', async () => {
    await plant();
    for (const host of [platform, adminHost, checkout, shopB]) {
      const who = await whoami(httpsServer, host);
      expect(trusted(who), host).toEqual([]);
      expect(who.authenticated, host).toBe(false);
    }
    // Platform and admin saw no cookie of any kind.
    for (const host of [platform, adminHost]) expect((await whoami(httpsServer, host)).cookieNames, host).toEqual([]);
  });

  it("keeps shopa's cart cookie away from shopb", async () => {
    await page.goto(urlOf(httpsServer, shopA, '/cart/add'));
    await page.evaluate(() => {
      document.cookie = '__Host-cart=evil; Path=/; Secure';
    });
    expect(trusted(await whoami(httpsServer, shopB))).toEqual([]);

    await page.goto(urlOf(httpsServer, shopB, '/cart/add'));
    const a = await whoami(httpsServer, shopA);
    expect(a.cartValue).not.toBe('cart-shopb');
    const carts = (await stored()).filter((c) => c.name === '__Host-cart').map((c) => c.domain).toSorted();
    expect(carts).toEqual([shopA, shopB]);
  });

  it('sends the checkout cookie only to the checkout host', async () => {
    await page.goto(urlOf(httpsServer, checkout, '/checkout/start'));
    for (const host of [shopA, platform, adminHost]) expect((await whoami(httpsServer, host)).cookieNames, host).toEqual([]);
    expect((await whoami(httpsServer, checkout)).cookieNames).toEqual(['__Host-checkout_session']);
  });
});
