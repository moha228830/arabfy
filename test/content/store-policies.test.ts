// Spec 14: each store has policy templates (return, privacy, contact) that the
// merchant fills in, prefilled from the store profile, kept per store behind row
// level security, shown on the store host at a stable path with every word
// escaped, and read and changed through /v1 routes under the settings scopes.
import { sql } from 'kysely';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scopesOfGroups, type Actor } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { STORE_POLICY_KINDS, storePolicyPath } from '../../src/modules/policies/index.ts';
import { createPoliciesKit, type PoliciesKit } from './policies-kit.ts';
import type { MerchantStore } from './kit.ts';

const LIST = z.array(z.object({ kind: z.string(), bodyAr: z.string(), bodyEn: z.string(), customised: z.boolean() }));

let kit: PoliciesKit;
let a: MerchantStore;
let b: MerchantStore;

beforeAll(async () => {
  kit = await createPoliciesKit();
  a = await kit.base.newStore();
  b = await kit.base.newStore();
  await kit.activate(a.id);
  await kit.activate(b.id);
});

afterAll(async () => {
  await kit.close();
});

const url = (store: MerchantStore, kind = ''): string => `/v1/stores/${store.id}/policies${kind === '' ? '' : `/${kind}`}`;
const token = (store: MerchantStore): string => store.owner.sessionToken;

async function refusal(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    if (isAppError(error)) return error.code;
    throw error;
  }
  return 'no error';
}

describe('the templates', () => {
  it('a new store has all three, prefilled from its profile, not yet customised', async () => {
    const reply = await kit.call(token(a), 'GET', url(a));
    expect(reply.status).toBe(200);
    const list = LIST.parse(reply.body);
    expect(list.map((p) => p.kind)).toEqual(['return', 'privacy', 'contact']);
    for (const policy of list) expect(policy.customised).toBe(false);
    const contact = list.find((p) => p.kind === 'contact');
    expect(contact?.bodyEn).toContain(a.email ?? 'no email');
    expect(contact?.bodyAr).toContain('متجر');
    expect(list.find((p) => p.kind === 'return')?.bodyEn).toContain('Shop');
  });

  it('the stable paths a theme links to', () => {
    expect(STORE_POLICY_KINDS.map(storePolicyPath)).toEqual(['/policies/return', '/policies/privacy', '/policies/contact']);
  });
});

describe('the merchant routes', () => {
  it('fills one policy, reads it back, and the others stay templates', async () => {
    const put = await kit.call(token(a), 'PUT', url(a, 'return'), { bodyAr: 'الإرجاع خلال ٧ أيام', bodyEn: 'Returns within 7 days' });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ kind: 'return', bodyAr: 'الإرجاع خلال ٧ أيام', bodyEn: 'Returns within 7 days', customised: true });
    const got = await kit.call(token(a), 'GET', url(a, 'return'));
    expect(got.body).toMatchObject({ bodyEn: 'Returns within 7 days', customised: true });
    const privacy = await kit.call(token(a), 'GET', url(a, 'privacy'));
    expect(privacy.body).toMatchObject({ customised: false });
  });

  it('a partial update keeps the other language', async () => {
    await kit.call(token(a), 'PUT', url(a, 'contact'), { bodyAr: 'اتصل بنا', bodyEn: 'Call us' });
    const put = await kit.call(token(a), 'PUT', url(a, 'contact'), { bodyEn: 'Write to us' });
    expect(put.body).toMatchObject({ bodyAr: 'اتصل بنا', bodyEn: 'Write to us' });
  });

  it('refuses an unknown kind, an unknown field and a text that is too long', async () => {
    expect((await kit.call(token(a), 'GET', url(a, 'shipping'))).status).toBe(400);
    expect((await kit.call(token(a), 'PUT', url(a, 'return'), { html: '<b>' })).status).toBe(400);
    expect((await kit.call(token(a), 'PUT', url(a, 'return'), { bodyAr: 'x'.repeat(20_001) })).status).toBe(400);
  });

  it('needs a session', async () => {
    expect((await kit.call(undefined, 'GET', url(a))).status).toBe(401);
  });
});

describe('tenant isolation', () => {
  it("another store's owner gets 404 on every route, and cannot write", async () => {
    await kit.call(token(a), 'PUT', url(a, 'privacy'), { bodyEn: 'A privacy' });
    expect((await kit.call(token(b), 'GET', url(a))).status).toBe(404);
    expect((await kit.call(token(b), 'GET', url(a, 'privacy'))).status).toBe(404);
    expect((await kit.call(token(b), 'PUT', url(a, 'privacy'), { bodyEn: 'hijack' })).status).toBe(404);
    const stored = await kit.base.h.td.admin.query('SELECT body_en FROM store_policies WHERE store_id = $1 AND kind = $2', [a.id, 'privacy']);
    expect(stored.rows).toEqual([{ body_en: 'A privacy' }]);
  });

  it("each store's own text stays its own", async () => {
    await kit.call(token(a), 'PUT', url(a, 'return'), { bodyEn: 'A returns' });
    await kit.call(token(b), 'PUT', url(b, 'return'), { bodyEn: 'B returns' });
    expect((await kit.call(token(a), 'GET', url(a, 'return'))).body).toMatchObject({ bodyEn: 'A returns' });
    expect((await kit.call(token(b), 'GET', url(b, 'return'))).body).toMatchObject({ bodyEn: 'B returns' });
  });

  it('the database itself shows a store only its own rows, and a connection with no store none', async () => {
    const db = kit.base.h.td.db;
    const seenByA = await db.withStore(a.id, (tx) => sql<{ store_id: string }>`SELECT DISTINCT store_id FROM store_policies`.execute(tx));
    expect(seenByA.rows.map((r) => r.store_id)).toEqual([a.id]);
    const seenByNobody = await db.withStore('00000000-0000-0000-0000-000000000000', (tx) => sql`SELECT 1 FROM store_policies`.execute(tx));
    expect(seenByNobody.rows).toEqual([]);
    await expect(
      db.withStore(a.id, (tx) => sql`INSERT INTO store_policies (store_id, kind, updated_at) VALUES (${b.id}, 'contact', now())`.execute(tx)),
    ).rejects.toThrow(/row-level security/u);
  });
});

const staff = (groups: Parameters<typeof scopesOfGroups>[0], storeId: string): Actor => ({
  kind: 'staff',
  id: '11111111-1111-4111-8111-111111111111',
  storeId,
  scopes: scopesOfGroups(groups),
});

describe('who may change them', () => {
  it('staff in the settings group read and write', async () => {
    const actor = staff(['settings'], a.id);
    expect((await kit.policies.update(actor, 'contact', { bodyEn: 'staff wrote this' })).bodyEn).toBe('staff wrote this');
    expect((await kit.policies.get(actor, 'contact')).bodyEn).toBe('staff wrote this');
  });

  it('staff without the settings group neither read nor write', async () => {
    const actor = staff(['catalog', 'content'], a.id);
    expect(await refusal(kit.policies.get(actor, 'contact'))).toBe('actor.scope_missing');
    expect(await refusal(kit.policies.update(actor, 'contact', { bodyEn: 'x' }))).toBe('actor.scope_missing');
  });

  it('an AI job and a platform admin never write', async () => {
    const ai: Actor = { kind: 'ai_job', id: '22222222-2222-4222-8222-222222222222', storeId: a.id, scopes: scopesOfGroups(['settings']) };
    expect(await refusal(kit.policies.update(ai, 'contact', { bodyEn: 'x' }))).not.toBe('no error');
    const admin: Actor = { kind: 'platform_admin', id: '33333333-3333-4333-8333-333333333333', storeId: a.id, scopes: scopesOfGroups([]) };
    expect(await refusal(kit.policies.update(admin, 'contact', { bodyEn: 'x' }))).toBe('actor.scope_missing');
  });
});

describe('the storefront page', () => {
  it('serves a filled policy at /policies/<kind> on the store host', async () => {
    await kit.call(token(a), 'PUT', url(a, 'return'), { bodyAr: 'نص الإرجاع', bodyEn: 'Return text' });
    const ar = await kit.get(kit.storefront, a.host, '/policies/return');
    expect(ar.status).toBe(200);
    expect(ar.body).toContain('نص الإرجاع');
    expect(ar.body).toContain('lang="ar"');
    const en = await kit.get(kit.storefront, a.host, '/policies/return?lang=en');
    expect(en.body).toContain('Return text');
    expect(en.body).toContain('lang="en"');
  });

  it('shows the title in the page\'s language only: the other language is offered by its own name, not by a second title', async () => {
    await kit.call(token(a), 'PUT', url(a, 'return'), { bodyAr: 'نص الإرجاع', bodyEn: 'Return text' });
    const en = (await kit.get(kit.storefront, a.host, '/policies/return?lang=en')).body;
    const links = /<nav>([\s\S]*?)<\/nav>/u.exec(en)?.[1] ?? '';
    expect(links).toContain('hreflang="ar" lang="ar">العربية</a>');
    // Everything the shopper reads outside that link is English: no Arabic title beside «Return policy».
    expect(en.replace(/<nav>[\s\S]*?<\/nav>/u, '').replace(/<style>[\s\S]*?<\/style>/u, '')).not.toMatch(/[\u0600-\u06FF]/u);
    expect(en).toContain('<h1>Return policy');
    const ar = (await kit.get(kit.storefront, a.host, '/policies/return')).body;
    expect(/<nav>([\s\S]*?)<\/nav>/u.exec(ar)?.[1]).toContain('hreflang="en" lang="en">English</a>');
    expect(ar).toContain('<h1>سياسة الإرجاع');
    expect(ar.replace(/<nav>[\s\S]*?<\/nav>/u, '')).not.toContain('Return policy');
  });

  it('serves the template, prefilled, for a policy the merchant has not touched', async () => {
    const c = await kit.base.newStore({ email: 'hello@fresh-shop.test' });
    await kit.activate(c.id);
    const reply = await kit.get(kit.storefront, c.host, '/policies/contact?lang=en');
    expect(reply.status).toBe(200);
    expect(reply.body).toContain('hello@fresh-shop.test');
  });

  it('escapes every word the merchant typed', async () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)> & "quoted" \'single\'';
    await kit.call(token(a), 'PUT', url(a, 'privacy'), { bodyAr: evil, bodyEn: evil });
    for (const lang of ['ar', 'en']) {
      const reply = await kit.get(kit.storefront, a.host, `/policies/privacy?lang=${lang}`);
      expect(reply.status).toBe(200);
      expect(reply.body).not.toContain('<script>alert');
      expect(reply.body).not.toContain('<img');
      expect(reply.body).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(reply.body).toContain('&amp;');
      expect(reply.body).toContain('&quot;quoted&quot;');
    }
  });

  it('a script-free page under its own policy, never cached by a shared proxy for ever', async () => {
    const reply = await kit.get(kit.storefront, a.host, '/policies/return');
    expect(reply.headers['content-security-policy']).toContain("default-src 'none'");
    // The one policy of a store address (11.3): the page has no script, and nothing in the policy lets it have one but its own site's files.
    expect(reply.body).not.toMatch(/<script/iu);
    expect(reply.headers['referrer-policy']).toBe('no-referrer');
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
    expect(reply.headers['set-cookie']).toBeUndefined();
  });

  it("a store never shows another store's text", async () => {
    await kit.call(token(b), 'PUT', url(b, 'contact'), { bodyEn: 'B only', bodyAr: 'للمتجر ب فقط' });
    const reply = await kit.get(kit.storefront, a.host, '/policies/contact?lang=en');
    expect(reply.body).not.toContain('B only');
  });

  it('is a 404 for an unknown kind, a platform host, an unknown store or a store that is not shown', async () => {
    expect((await kit.get(kit.storefront, a.host, '/policies/shipping')).status).toBe(404);
    expect((await kit.get(kit.storefront, 'arabfy.localhost', '/policies/return')).status).toBe(404);
    expect((await kit.get(kit.storefront, 'nosuchstore.stores.localhost', '/policies/return')).status).toBe(404);
    const hidden = await kit.base.newStore();
    expect((await kit.get(kit.storefront, hidden.host, '/policies/return')).status).toBe(404);
  });

  it('a policy emptied in both languages is a 404; in one language it falls back to the other', async () => {
    await kit.call(token(b), 'PUT', url(b, 'return'), { bodyAr: '', bodyEn: 'English only' });
    const fallback = await kit.get(kit.storefront, b.host, '/policies/return?lang=ar');
    expect(fallback.status).toBe(200);
    expect(fallback.body).toContain('English only');
    expect(fallback.body).toContain('lang="en"');
    await kit.call(token(b), 'PUT', url(b, 'return'), { bodyEn: '' });
    expect((await kit.get(kit.storefront, b.host, '/policies/return')).status).toBe(404);
  });
});
