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

// The storefront page of a policy is a page of the theme: test/themes/policy-pages.test.ts.

describe('blanks left to fill in (audit round 4)', () => {
  const BLANK = /\[[^\]\n]*\p{L}[^\]\n]*\]/u;

  it('no template a new store gets carries a blank, so nothing «[عدد]» is ever published', async () => {
    const fresh = await kit.base.newStore();
    const list = LIST.parse((await kit.call(token(fresh), 'GET', url(fresh))).body);
    for (const policy of list) {
      expect(policy.bodyAr, `${policy.kind} ar`).not.toMatch(BLANK);
      expect(policy.bodyEn, `${policy.kind} en`).not.toMatch(BLANK);
    }
    const ret = list.find((p) => p.kind === 'return');
    expect(ret?.bodyAr).toContain('7 أيام');
    expect(ret?.bodyEn).toContain('within 7 days');
  });

  it('saving a text that still has a blank is refused, in both languages, and nothing is stored', async () => {
    for (const body of [{ bodyAr: 'خلال [عدد] أيام' }, { bodyEn: 'within [number] days' }, { bodyEn: 'Replies in [time]: [working hours]' }]) {
      const reply = await kit.call(token(a), 'PUT', url(a, 'contact'), body);
      expect(reply.status).toBe(400);
      expect(JSON.stringify(reply.body)).toContain('policies.placeholder_left');
    }
    const stored = await kit.call(token(a), 'GET', url(a, 'contact'));
    expect(JSON.stringify(stored.body)).not.toMatch(/\[(عدد|number|time)\]/u);
  });

  it('brackets round a number or a link are text, not a blank', async () => {
    const reply = await kit.call(token(a), 'PUT', url(a, 'contact'), { bodyEn: 'See note [1] and [2024]' });
    expect(reply.status).toBe(200);
  });
});
