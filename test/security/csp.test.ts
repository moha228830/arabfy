// SEC-6 (spec 11.3, 17): every answer of the stores' listener carries the content security policy of 11.3, byte for
// byte, and the other headers 17 lists, whatever the route kind: a theme page, its 404, an engine page, the assets, the
// policy pages, the cart and form doors, a preview (whose bridge is a FILE under `script-src 'self'`, so its policy is the
// same and the bridge is nowhere else), and the checkout host's pages, which carry their own, stricter policy (17's table).
// The program is the real one, on real sockets, for both schemes: HSTS is for https only.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/kernel/clock.ts';
import { createPreviewTokens } from '../../src/modules/themes/application/preview-token.ts';
import { createPostgresPreviewTokenStore } from '../../src/modules/themes/infra/postgres-preview-tokens.ts';
import { baseThemeFiles } from '../themes/storefront-kit.ts';
import { seedVersion } from '../themes/db-seed.ts';
import { bootProgram, type Answer, type Program, type Shop } from './program-kit.ts';

const HSTS = 'max-age=63072000; includeSubDomains';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

/** The policy of 11.3 as the spec writes it, with the scheme and the domains filled in. */
const storePolicy = (scheme: string): string =>
  [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' ${scheme}://media.stores.localhost`,
    "font-src 'self'",
    "connect-src 'self'",
    `form-action 'self' ${scheme}://checkout.stores.localhost`,
    "base-uri 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    `frame-ancestors ${scheme}://arabfy.localhost`,
  ].join('; ');

/** 17's table for the checkout host: its own site's styles only, nothing inline, framed by nobody. */
const checkoutPolicy = (scheme: string): string => `default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' ${scheme}://media.stores.localhost; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;

interface Seen {
  readonly label: string;
  readonly answer: Answer;
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(', ') : value;
}

async function storeRoutes(p: Program, shop: Shop, suspended: Shop, draftVersion: string, previewHost: string): Promise<Seen[]> {
  const host = shop.host;
  const get = (path: string, h = host, headers: Record<string, string> = {}): Promise<Answer> => p.send({ host: h, path, headers });
  const post = (path: string, body: string, headers: Record<string, string> = {}): Promise<Answer> => p.send({ host, method: 'POST', path, body, headers: { ...FORM, ...headers } });
  const version = (await p.td.admin.query<{ id: string }>("SELECT id FROM theme_versions WHERE store_id = $1 AND status = 'published'", [shop.storeId])).rows[0]?.id ?? '';
  const seen: Seen[] = [];
  const see = async (label: string, answer: Promise<Answer>): Promise<void> => void seen.push({ label, answer: await answer });
  // Theme pages and the engine's own pages.
  for (const path of ['/', '/collections', '/collections/all', '/cart', '/search', '/search?q=%3Cscript%3E', '/pages/none', '/products/none', '/nothing/here', '/%00', '/a/../../b']) await see(`GET ${path}`, get(path));
  await see('HEAD /', p.send({ host, method: 'HEAD', path: '/' }));
  await see('GET / (if-none-match *)', get('/', host, { 'if-none-match': '*' }));
  await see('GET asset', get(`/assets/${version}/theme.css`));
  await see('GET missing asset', get(`/assets/${version}/missing.css`));
  await see('GET asset of a version that is not there', get('/assets/not-a-version/theme.css'));
  await see('GET font', get('/_fonts/none.woff2'));
  await see('GET bridge name on a store', get(`/assets/${draftVersion}/arabfy-preview-bridge.js`));
  await see('GET suspended store', get('/', suspended.host));
  await see('GET unknown store', get('/', `nobody-here.${p.domains.stores}`));
  await see('GET platform host on the stores listener', get('/', p.domains.platform));
  await see('GET service worker fetch', get('/', host, { 'service-worker': 'script' }));
  await see('POST / (405)', post('/', 'a=1'));
  await see('DELETE / (405)', p.send({ host, method: 'DELETE', path: '/' }));
  await see('GET too long (414)', get(`/${'a'.repeat(2100)}`));
  // The policy pages of the store, and the doors of the cart and the forms.
  for (const path of ['/policies/return', '/policies/privacy', '/policies/contact', '/policies/nothing', '/policies/return?lang=en']) await see(`GET ${path}`, get(path));
  await see('GET /cart.json', get('/cart.json'));
  await see('POST /cart/add', post('/cart/add', `id=${shop.variantId}&quantity=1`));
  await see('POST /cart/add (bad)', post('/cart/add', 'id=nope&quantity=x'));
  await see('POST /cart/add (other site)', post('/cart/add', `id=${shop.variantId}`, { origin: 'https://evil.example' }));
  await see('POST /cart/update', post('/cart/update', 'updates[]=1'));
  await see('POST /cart/change', post('/cart/change', 'line=1&quantity=0'));
  await see('POST /contact', post('/contact', 'name=A&email=a%40example.com&message=hello'));
  await see('POST /contact (bad)', post('/contact', 'name='));
  await see('POST /contact (json)', post('/contact', 'name=A&email=a%40example.com&message=hello', { accept: 'application/json' }));
  await see('POST /newsletter', post('/newsletter', 'email=a%40example.com'));
  await see('POST /checkout (no cart)', post('/checkout', ''));
  await see('POST /checkout (other site)', post('/checkout', '', { origin: 'https://evil.example' }));
  // The preview host: the same policy, and the bridge as a file of its own.
  await see('GET preview /', get('/', previewHost));
  await see('GET preview 404', get('/products/none', previewHost));
  await see('GET preview bridge', get(`/assets/${draftVersion}/arabfy-preview-bridge.js`, previewHost));
  await see('GET preview asset', get(`/assets/${draftVersion}/theme.css`, previewHost));
  await see('GET preview with a dead token', get('/', `${'0'.repeat(20)}--${shop.subdomain}.${p.domains.stores}`));
  return seen;
}

async function checkoutRoutes(p: Program, shop: Shop): Promise<Seen[]> {
  const host = `checkout.${p.domains.stores}`;
  const seen: Seen[] = [];
  const see = async (label: string, answer: Promise<Answer>): Promise<void> => void seen.push({ label, answer: await answer });
  const added = await p.send({ host: shop.host, method: 'POST', path: '/cart/add', body: `id=${shop.variantId}&quantity=1`, headers: FORM });
  const cart = /__Host-cart=([^;]+)/u.exec(one(added.headers['set-cookie']) ?? '')?.[1] ?? '';
  const started = await p.send({ host: shop.host, method: 'POST', path: '/checkout', body: '', headers: { ...FORM, cookie: `__Host-cart=${cart}` } });
  const session = new URL(one(started.headers['location']) ?? 'http://x/').pathname;
  await see('GET /c/<token>', p.send({ host, path: session }));
  await see('GET /c/<unknown>', p.send({ host, path: '/c/AAAAAAAAAAAAAAAAAAAAAA' }));
  await see('POST /c/<token> (invalid)', p.send({ host, method: 'POST', path: session, body: 'name=&phone=1', headers: FORM }));
  await see('POST /c/<token> (other site)', p.send({ host, method: 'POST', path: session, body: 'name=x', headers: { ...FORM, origin: 'https://evil.example' } }));
  await see('GET /checkout.css', p.send({ host, path: '/checkout.css' }));
  await see('GET /track/<store>', p.send({ host, path: `/track/${shop.subdomain}` }));
  await see('GET /track/<unknown store>', p.send({ host, path: '/track/nobody-here' }));
  await see('POST /track/<store> (miss)', p.send({ host, method: 'POST', path: `/track/${shop.subdomain}`, body: 'number=1&phone=0500000000', headers: FORM }));
  await see('GET /o/<store>/<unknown>', p.send({ host, path: `/o/${shop.subdomain}/AAAAAAAAAAAAAAAAAAAAAA` }));
  await see('GET /nothing on the checkout host', p.send({ host, path: '/nothing' }));
  return seen;
}

describe.each([['http'], ['https']] as const)('SEC-6 on %s', (scheme) => {
  let p: Program;
  let shop: Shop;
  let stores: Seen[];
  let checkout: Seen[];
  let draftVersion = '';
  let previewHost = '';

  beforeAll(async () => {
    p = await bootProgram({ scheme });
    shop = await p.shop();
    const suspended = await p.shop({ status: 'suspended' });
    draftVersion = await seedVersion(p.td, shop.storeId, { final: 'draft', files: await baseThemeFiles() });
    const previews = createPreviewTokens({ store: createPostgresPreviewTokenStore(p.td.db), clock: systemClock });
    previewHost = `${(await previews.create({ storeId: shop.storeId, versionId: draftVersion })).token}--${shop.subdomain}.${p.domains.stores}`;
    stores = await storeRoutes(p, shop, suspended, draftVersion, previewHost);
    checkout = await checkoutRoutes(p, shop);
  }, 120_000);
  afterAll(async () => {
    await p.stop();
  });

  it('covers every kind of answer: pages, 404, engine pages, policies, doors, a preview', () => {
    const statuses = new Set(stores.map((s) => s.answer.status));
    for (const wanted of [200, 303, 400, 403, 404, 405, 414]) expect(statuses.has(wanted), `a ${String(wanted)} answer`).toBe(true);
    expect(stores.length).toBeGreaterThan(40);
    expect(checkout.some((s) => s.answer.status === 200)).toBe(true);
  });

  it("carries the policy of 11.3, exactly, on every answer of a store address", () => {
    // A path the checkout host does not know falls to the storefront's own 404: an engine page of a store address.
    const wrong = [...stores, ...checkout.filter((c) => c.label.includes('on the checkout host'))].filter((s) => one(s.answer.headers['content-security-policy']) !== storePolicy(scheme)).map((s) => `${s.label} -> ${String(s.answer.status)}: ${String(one(s.answer.headers['content-security-policy']))}`);
    expect(wrong).toEqual([]);
  });

  it('carries the other headers of 17 on every answer of a store address', () => {
    const wrong: string[] = [];
    for (const { label, answer } of stores) {
      if (one(answer.headers['x-content-type-options']) !== 'nosniff') wrong.push(`${label}: nosniff`);
      if (one(answer.headers['referrer-policy']) !== 'no-referrer') wrong.push(`${label}: referrer-policy`);
      if (one(answer.headers['strict-transport-security']) !== (scheme === 'https' ? HSTS : undefined)) wrong.push(`${label}: hsts`);
      if (answer.headers['set-cookie'] !== undefined && !label.includes('cart') && !label.includes('checkout')) wrong.push(`${label}: sets a cookie`);
    }
    expect(wrong).toEqual([]);
  });

  it("carries 17's policy for the checkout host and the other headers on every answer of it", () => {
    const wrong: string[] = [];
    for (const { label, answer } of checkout.filter((c) => !c.label.includes('on the checkout host'))) {
      if (one(answer.headers['content-security-policy']) !== checkoutPolicy(scheme)) wrong.push(`${label}: csp ${String(one(answer.headers['content-security-policy']))}`);
      if (one(answer.headers['x-content-type-options']) !== 'nosniff') wrong.push(`${label}: nosniff`);
      if (one(answer.headers['referrer-policy']) !== 'no-referrer') wrong.push(`${label}: referrer-policy`);
      if (one(answer.headers['strict-transport-security']) !== (scheme === 'https' ? HSTS : undefined)) wrong.push(`${label}: hsts`);
    }
    expect(wrong).toEqual([]);
  });

  it('has no unsafe source anywhere in the policy of a store but the inline STYLE the spec allows', () => {
    const policy = storePolicy(scheme);
    expect(policy.match(/unsafe-[a-z-]+/gu)).toEqual(['unsafe-inline']);
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
    expect(policy).not.toMatch(/script-src[^;]*unsafe/u);
    expect(policy).not.toContain('*');
  });

  const find = (label: string): Answer | undefined => stores.find((s) => s.label === label)?.answer;

  it('puts the preview bridge in a preview page and nowhere else, and serves its file on the preview host only', () => {
    expect(find('GET preview /')?.body).toContain('arabfy-preview-bridge.js');
    expect(find('GET preview bridge')?.status).toBe(200);
    for (const { label, answer } of stores.filter((s) => !s.label.startsWith('GET preview'))) expect(answer.body, label).not.toContain('arabfy-preview-bridge');
    expect(find('GET bridge name on a store')?.status).toBe(404);
  });

  it('keeps a preview out of every cache and says so', () => {
    for (const label of ['GET preview /', 'GET preview 404', 'GET preview bridge', 'GET preview asset']) {
      const answer = stores.find((s) => s.label === label)?.answer;
      expect(one(answer?.headers['cache-control']), label).toBe('private, no-store');
    }
  });

  it('sets no inline script in any page of a store address', () => {
    for (const { label, answer } of stores) {
      if (!String(one(answer.headers['content-type'])).startsWith('text/html')) continue;
      const inline = [...answer.body.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/ld\+json")[^>]*>/giu)];
      expect(inline.length, label).toBe(0);
      expect(answer.body, label).not.toMatch(/\son[a-z]+\s*=/iu);
    }
  });

  it('is deterministic: the policy string hashes to the same value on every answer', () => {
    const hashes = new Set(stores.map((s) => createHash('sha256').update(one(s.answer.headers['content-security-policy']) ?? '').digest('hex')));
    expect(hashes.size).toBe(1);
  });
});
