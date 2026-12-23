// Spec 14, audit round 4 (item 4): a store's policy pages (/policies/return, /privacy, /contact) are pages of the
// store: drawn inside the theme's layout with its header, footer, cart and fonts, in the language the shopper
// reads, with every link carrying that language. The text comes from the policies module; a blank left in a saved
// text (the «[عدد]» of an old template) never reaches a shopper.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../src/kernel/actor.ts';
import { createStorePolicies, type StorePoliciesService, type StorePolicyKind } from '../../src/modules/policies/index.ts';
import { isStorePolicyKind } from '../../src/modules/policies/application/kinds.ts';
import { createPostgresPolicies } from '../../src/modules/policies/infra/postgres-policies.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

let td: TestDatabase;
let h: Harness;
let policies: StorePoliciesService;
let storeId: string;
const SUB = 'policyshop';

const writer = (id: string): Actor => ({ kind: 'staff', id: '11111111-1111-4111-8111-111111111111', storeId: id, scopes: scopesOfGroups(['settings']) });

beforeAll(async () => {
  td = await createTestDatabase();
  policies = createStorePolicies({ repository: createPostgresPolicies(td.db), stores: { resolve: (subdomain) => td.db.resolveStore(subdomain) } });
  h = await startHarness({
    database: td,
    policies: { read: async (id, kind, locale) => (isStorePolicyKind(kind) ? await policies.textFor(id, kind, locale) : undefined) },
  });
  storeId = (await h.seedLiveStore(SUB)).id;
}, 120_000);

afterAll(async () => {
  await h.close();
  await td.drop();
});

const get = (path: string, host = storeHost(SUB)) => h.get(host, path);
const put = (kind: StorePolicyKind, bodyAr: string, bodyEn: string) => policies.update(writer(storeId), kind, { bodyAr, bodyEn });

describe('a policy page is a page of the store', () => {
  it('has the theme header, footer, cart, fonts and stylesheet, not the browser default', async () => {
    await put('return', 'نص الإرجاع', 'Return text');
    const page = await get('/policies/return');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('class="header__brand"');
    expect(page.body).toMatch(/class="[^"]*\bheader__cart\b/u);
    expect(page.body).toContain('class="footer"');
    expect(page.body).toMatch(/<link rel="stylesheet" href="\/assets\/[^"]+\/theme\.css"/u);
    expect(page.body).toContain('--font-body');
    expect(page.body).toContain('نص الإرجاع');
    expect(page.body).toContain('سياسة الإرجاع');
    expect(page.body).toContain('lang="ar"');
  });

  it('in English: the text is English and every internal link, the home link first, keeps ?lang=en', async () => {
    await put('return', 'نص الإرجاع', 'Return text');
    const page = await get('/policies/return?lang=en');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Return text');
    expect(page.body).toContain('lang="en"');
    expect(page.body).toContain('href="/?lang=en"');
    const links = [...page.body.matchAll(/<a (?![^>]*hreflang)[^>]*href="(\/[^"]*)"/gu)].map((m) => m[1] ?? '').filter((href) => !href.startsWith('/_fonts') && !href.startsWith('/assets'));
    expect(links.length).toBeGreaterThan(3);
    for (const href of links) expect(href, `a link without the language: ${href}`).toContain('lang=en');
  });

  it('shows the policy title in the page language only', async () => {
    await put('privacy', 'خصوصيتك', 'Your privacy');
    const en = (await get('/policies/privacy?lang=en')).body;
    expect(en).toContain('<h1 class="page-banner__title">Privacy policy</h1>');
    expect(en).toContain('<title>Privacy policy');
    const ar = (await get('/policies/privacy')).body;
    expect(ar).toContain('<h1 class="page-banner__title">سياسة الخصوصية</h1>');
  });

  it('draws the template, prefilled, for a policy the merchant has not touched', async () => {
    const page = await get('/policies/contact?lang=en');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`Contact Shop ${SUB}`);
  });

  it('escapes every word the merchant typed', async () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)> & "quoted"';
    await put('contact', evil, evil);
    for (const lang of ['ar', 'en']) {
      const page = await get(`/policies/contact?lang=${lang}`);
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toContain('<script>alert');
      expect(page.body).not.toContain('<img src=x');
      expect(page.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    }
  });

  it('keeps the one policy of a store address and sets no cookie', async () => {
    const page = await get('/policies/return');
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['set-cookie']).toBeUndefined();
  });

  it('is a 404 for an unknown kind, a platform host, an unknown store and a store that is not shown', async () => {
    expect((await get('/policies/shipping')).statusCode).toBe(404);
    expect((await get('/policies/return', 'arabfy.localhost')).statusCode).toBe(404);
    expect((await get('/policies/return', storeHost('nosuchstore'))).statusCode).toBe(404);
    await h.seedLiveStore('hiddenshop', { status: 'suspended' });
    expect((await get('/policies/return', storeHost('hiddenshop'))).statusCode).toBe(503);
  });

  it('a policy emptied in both languages is a 404; in one language it falls back to the other', async () => {
    await put('return', '', 'English only');
    const fallback = await get('/policies/return?lang=ar');
    expect(fallback.statusCode).toBe(200);
    expect(fallback.body).toContain('English only');
    expect(fallback.body).toContain('lang="en"');
    await put('return', '', '');
    expect((await get('/policies/return')).statusCode).toBe(404);
  });
});

describe('no blank ever reaches a shopper', () => {
  it('a text saved with «[عدد]» before blanks were refused shows the template of that language instead', async () => {
    // Planted past the use case, as an old row would be.
    await td.admin.query(
      `INSERT INTO store_policies (store_id, kind, body_ar, body_en, updated_at) VALUES ($1, 'privacy', $2, $3, now())
       ON CONFLICT (store_id, kind) DO UPDATE SET body_ar = EXCLUDED.body_ar, body_en = EXCLUDED.body_en`,
      [storeId, 'نرجع خلال [عدد] أيام', 'Returns within [number] days'],
    );
    for (const path of ['/policies/privacy', '/policies/privacy?lang=en']) {
      const page = await get(path);
      expect(page.statusCode).toBe(200);
      expect(page.body).not.toMatch(/\[(عدد|number)\]/u);
    }
  });

  it('the template a new store gets has no blank in either language, for every policy', async () => {
    const fresh = (await h.seedLiveStore('freshshop')).id;
    for (const kind of ['return', 'privacy', 'contact'] as const) {
      for (const lang of ['ar', 'en'] as const) {
        const text = await policies.textFor(fresh, kind, lang);
        expect(text?.body).toBeDefined();
        expect(text?.body).not.toMatch(/\[[^\]\n]*\p{L}[^\]\n]*\]/u);
      }
    }
  });
});
