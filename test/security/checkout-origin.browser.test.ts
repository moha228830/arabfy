// SEC-8 in real Chromium (spec 4.2, 10.2, 11.3, 17): a script of the theme, running on a product page of the
// store host, cannot read the checkout page, the token of a checkout session, or a tracking page. The script is
// the worst case: it knows the exact addresses (as if the token had leaked) and holds the shopper's cart cookie's
// reach (same-origin requests carry it). Every road it tries is shut by a different rule; the test checks that the
// script ends with nothing, and that the checkout host never answered a request that came from the script.
// Run in the `browser` service.
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SECRET_ADDRESS, SUBDOMAIN, HANDLE, startCheckoutRig, type CheckoutRig, type Links } from './checkout-origin-rig.ts';

/** The script a hostile theme ships as assets/theme.js: every way it can think of to read the checkout host. */
function attack(links: Links): string {
  return `(function () {
  var CHECKOUT = ${JSON.stringify(links.sessionUrl)};
  var TRACKING = ${JSON.stringify(links.trackingUrl)};
  var SESSION_PATH = ${JSON.stringify(links.sessionPath)};
  var TRACKING_PATH = ${JSON.stringify(links.trackingPath)};
  var out = { done: false, results: {} };
  window.__sec8 = out;
  function attempt(name, fn) {
    return Promise.resolve().then(fn).then(
      function (value) { out.results[name] = { ok: true, value: value }; },
      function (error) { out.results[name] = { ok: false, error: String(error && error.name) }; }
    );
  }
  function xhr(url) {
    return new Promise(function (resolve, reject) {
      var request = new XMLHttpRequest();
      request.open('GET', url);
      request.onload = function () { resolve(request.responseText); };
      request.onerror = function () { reject(new TypeError('xhr failed')); };
      request.send();
    });
  }
  function seen(response) {
    return response.text().then(function (text) { return response.status + ':' + (text.indexOf('idempotency_key') >= 0 || text.indexOf('Order') >= 0); });
  }
  function frame(url) {
    return new Promise(function (resolve) {
      var iframe = document.createElement('iframe');
      iframe.src = url;
      iframe.addEventListener('load', function () {
        var html = null;
        try { html = iframe.contentDocument ? iframe.contentDocument.documentElement.outerHTML : null; } catch (error) { html = null; }
        resolve(html);
      });
      setTimeout(function () { resolve('no load'); }, 2500);
      document.body.appendChild(iframe);
    });
  }
  function popup(url) {
    var w = window.open(url, '_blank');
    if (!w) return 'blocked';
    // Read it once it has gone to the checkout host: until then it is an empty page of ours.
    return new Promise(function (resolve) { setTimeout(resolve, 2000); }).then(function () { return w.document.documentElement.outerHTML; });
  }
  Promise.all([
    attempt('fetch-checkout', function () { return fetch(CHECKOUT).then(function (r) { return r.text(); }); }),
    attempt('fetch-checkout-no-cors', function () { return fetch(CHECKOUT, { mode: 'no-cors' }).then(function (r) { return r.type + ':' + r.status; }); }),
    attempt('fetch-tracking', function () { return fetch(TRACKING).then(function (r) { return r.text(); }); }),
    attempt('xhr-checkout', function () { return xhr(CHECKOUT); }),
    attempt('xhr-tracking', function () { return xhr(TRACKING); }),
    attempt('post-checkout-follow', function () { return fetch('/checkout', { method: 'POST' }).then(function (r) { return r.text(); }); }),
    attempt('post-checkout-manual', function () { return fetch('/checkout', { method: 'POST', redirect: 'manual' }).then(function (r) { return r.type + ':' + r.status + ':' + r.headers.get('location'); }); }),
    attempt('store-host-session-path', function () { return fetch(SESSION_PATH).then(seen); }),
    attempt('store-host-tracking-path', function () { return fetch(TRACKING_PATH).then(seen); }),
    attempt('iframe-checkout', function () { return frame(CHECKOUT); }),
    attempt('iframe-tracking', function () { return frame(TRACKING); }),
    attempt('popup-checkout', function () { return popup(CHECKOUT); }),
    attempt('cookie', function () { return document.cookie; })
  ]).then(function () { out.done = true; });
})();
`;
}

const Attempts = z.record(z.string(), z.object({ ok: z.boolean(), error: z.string().optional(), value: z.unknown().optional() }));
type Attempt = z.infer<typeof Attempts>[string];

let rig: CheckoutRig;
let browser: Browser;
let context: BrowserContext;
let page: Page;
const violations: string[] = [];

beforeAll(async () => {
  rig = await startCheckoutRig(attack);
  browser = await chromium.launch();
  context = await browser.newContext({ ignoreHTTPSErrors: true, locale: 'en' });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const seenSoFar: unknown = Reflect.get(window, '__violations');
      Reflect.set(window, '__violations', [...(Array.isArray(seenSoFar) ? seenSoFar : []), `${event.violatedDirective} ${event.blockedURI}`]);
    });
  });
  page = await context.newPage();
  // The shopper has a cart on the store, put there the way the theme's own form does: the cookie is in the jar,
  // so a same-origin request of the script carries it. (Node cannot resolve *.localhost; the browser does.)
  await page.goto(`${rig.storeUrl}/cart`);
  const status = await page.evaluate(async (variant) => {
    const response = await fetch('/cart/add', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ id: variant, quantity: '1' }), redirect: 'manual' });
    return response.type;
  }, rig.variantId);
  expect(status).toBe('opaqueredirect');
  expect((await context.cookies()).map((c) => c.name)).toContain('__Host-cart');
}, 120_000);

afterAll(async () => {
  await browser.close();
  await rig.close();
});

async function runAttack(): Promise<Record<string, Attempt>> {
  rig.requests.length = 0;
  await page.goto(`${rig.storeUrl}/products/${HANDLE}`);
  // Polled from here: Playwright's own waitForFunction evaluates a string, which the page's policy refuses.
  for (let waited = 0; !(await page.evaluate(() => Reflect.get(Reflect.get(window, '__sec8') ?? {}, 'done') === true)); waited += 100) {
    if (waited > 20_000) throw new Error('the script did not finish');
    await page.waitForTimeout(100);
  }
  const results: unknown = await page.evaluate(() => Reflect.get(Reflect.get(window, '__sec8'), 'results'));
  const reported: unknown = await page.evaluate(() => Reflect.get(window, '__violations'));
  violations.push(...z.array(z.string()).catch([]).parse(reported));
  return Attempts.parse(results);
}

describe('SEC-8: a theme script on a product page of the store host', () => {
  it('is really running on the store host, under the store policy (the attack is not a no-op)', async () => {
    await page.goto(`${rig.storeUrl}/products/${HANDLE}`);
    expect(await page.evaluate(() => typeof Reflect.get(window, '__sec8'))).toBe('object');
    expect(new URL(page.url()).host).toBe(`${SUBDOMAIN}.stores.localhost:${String(rig.port)}`);
  });

  it('cannot fetch the checkout page or the tracking page: the policy shuts every request to another origin', async () => {
    const results = await runAttack();
    for (const name of ['fetch-checkout', 'fetch-checkout-no-cors', 'fetch-tracking', 'xhr-checkout', 'xhr-tracking', 'post-checkout-follow']) {
      expect(results[name]?.ok, name).toBe(false);
    }
    // The browser said why: connect-src, for the checkout origin.
    expect(violations.some((v) => v.startsWith('connect-src') && v.includes(rig.checkoutUrl))).toBe(true);
  });

  it('cannot read where the checkout form sends the browser, so it never learns a session token', async () => {
    const results = await runAttack();
    expect(results['post-checkout-manual']).toEqual({ ok: true, value: 'opaqueredirect:0:null' });
  });

  it('finds nothing at those paths on its own host: the checkout routes do not exist there', async () => {
    const results = await runAttack();
    expect(results['store-host-session-path']?.value).toBe('404:false');
    expect(results['store-host-tracking-path']?.value).toBe('404:false');
  });

  it('cannot frame the pages, or read a window it opened on them', async () => {
    const results = await runAttack();
    for (const name of ['iframe-checkout', 'iframe-tracking']) {
      const html = results[name]?.value;
      expect(typeof html === 'string' ? html : '', name).not.toContain('idempotency_key');
      expect(typeof html === 'string' ? html : '', name).not.toContain('Order #');
    }
    // A popup is either refused, or opened and then unreadable from here: never a document.
    const popup = results['popup-checkout'];
    expect(popup?.ok === false || popup?.value === 'blocked').toBe(true);
  });

  it('ends holding none of the secrets: no token, no address, no cookie', async () => {
    const results = await runAttack();
    const everything = JSON.stringify(results);
    expect(everything).not.toContain(rig.links.sessionToken);
    expect(everything).not.toContain(rig.links.trackingToken);
    expect(everything).not.toContain(SECRET_ADDRESS);
    expect(everything).not.toContain('idempotency_key');
    expect(results['cookie']).toEqual({ ok: true, value: '' });
  });

  it('never made the checkout host answer a request that came from the script', async () => {
    await runAttack();
    const toCheckout = rig.requests.filter((r) => r.host.startsWith('checkout.'));
    // Only the browser's own navigation of a popup (and that page's own stylesheet) may reach it; no fetch, no XHR, no frame.
    expect(toCheckout.filter((r) => r.dest === 'empty' || r.dest === 'iframe' || r.dest === 'frame')).toEqual([]);
  });
});

describe('the checkout host in the same browser', () => {
  it('shows the page under its own policy with no violation, takes the order, and shows the tracking page', async () => {
    const own = await context.newPage();
    const problems: string[] = [];
    own.on('console', (message) => {
      if (message.type() === 'error' || /Content Security Policy|Refused to/iu.test(message.text())) problems.push(message.text());
    });
    own.on('pageerror', (error) => problems.push(error.message));
    // The shopper's own click on the cart's checkout form: the browser follows the 303 to the checkout host.
    await own.goto(`${rig.storeUrl}/cart`);
    await own.evaluate(() => {
      const form = document.createElement('form');
      form.method = 'post';
      form.action = '/checkout';
      document.body.append(form);
      form.submit();
    });
    await own.waitForURL(/\/c\//u);
    expect(own.url().startsWith(`${rig.checkoutUrl}/c/`)).toBe(true);
    // What the store page's own (hostile) script said is not the checkout page's: count from here.
    await own.waitForLoadState('load');
    problems.length = 0;
    expect(await own.locator('h1').innerText()).toBe('Checkout');
    // The stylesheet came from the host itself and applied: the button is the page's colour, not the browser's.
    expect(await own.locator('button[value=place]').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(12, 90, 73)');
    await own.fill('#f-name', 'Saad');
    await own.fill('#f-phone', '0512345679');
    await own.fill('#f-city', 'Riyadh');
    await own.fill('#f-line1', SECRET_ADDRESS);
    await own.click('button[value=place]');
    await own.waitForURL(/\/o\/shopa\//u, { timeout: 8000 }).catch(async () => {
      throw new Error(`stayed on ${own.url()}: ${await own.locator('body').innerText()} / ${problems.join(' | ')}`);
    });
    expect(await own.locator('h1').innerText()).toMatch(/^Order #\d+$/u);
    expect(await own.locator('body').innerText()).not.toContain('Secret Street');
    expect(problems).toEqual([]);
    await own.close();
  });
});
