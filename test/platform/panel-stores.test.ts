// The store routes of the panel under /v1 (PLT-1): list, create, rename, star,
// change the subdomain, close, reopen, and the members. Asked over HTTP against
// the real identity and stores modules, with the real Postgres audit.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { makeAdmin, type Registered } from '../identity/kit.ts';
import { createPanel, type Panel } from './panel-kit.ts';

let p: Panel;
let counter = 0;

beforeAll(async () => {
  p = await createPanel();
});

afterAll(async () => {
  await p.close();
});

function subdomain(): string {
  counter += 1;
  return `panel-${counter}-${randomUUID().slice(0, 6)}`;
}

const StoreBody = z.object({ id: z.string(), name: z.string(), subdomain: z.string(), status: z.string(), starred: z.boolean(), role: z.string() });
type StoreBody = z.infer<typeof StoreBody>;
const Members = z.array(z.object({ accountId: z.string(), role: z.string() }));

async function makeStore(token: string, name = 'Mine'): Promise<StoreBody> {
  const r = await p.call(token, 'POST', '/v1/stores', { name, subdomain: subdomain(), currency: 'SAR' });
  expect(r.status).toBe(201);
  return StoreBody.parse(r.body);
}

/** The owner proves the address over HTTP, and a platform admin approves the store: what a store needs before it can be closed and reopened. */
async function activate(owner: Registered, store: StoreBody): Promise<void> {
  expect((await p.call(owner.sessionToken, 'POST', '/v1/account/email/start')).status).toBe(204);
  const code = p.h.mail.sent.at(-1)?.code;
  expect((await p.call(owner.sessionToken, 'POST', '/v1/account/email/verify', { code })).status).toBe(204);
  const actor = await p.stores.actorIn({ kind: 'platform_admin', id: randomUUID() }, store.id);
  if (actor === undefined) throw new Error('a platform admin is an actor in every store');
  await p.stores.approveStore(actor);
}

describe('POST /v1/stores and GET /v1/stores', () => {
  it('creates a store for the signed-in account, who is its owner, pending review', async () => {
    const a = await p.signUp();
    const sub = subdomain();
    const r = await p.call(a.sessionToken, 'POST', '/v1/stores', { name: 'متجر الورد', subdomain: sub, currency: 'SAR', locale: 'ar' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: 'متجر الورد', subdomain: sub, status: 'pending_review', role: 'owner', currency: 'SAR', locale: 'ar', starred: false });
    const list = await p.call(a.sessionToken, 'GET', '/v1/stores');
    expect(list.status).toBe(200);
    expect(z.array(StoreBody).parse(list.body).map((s) => s.subdomain)).toEqual([sub]);
  });

  it("lists only the account's own stores", async () => {
    const a = await p.signUp();
    const b = await p.signUp();
    await makeStore(a.sessionToken);
    expect((await p.call(b.sessionToken, 'GET', '/v1/stores')).body).toEqual([]);
  });

  it('is refused without a session', async () => {
    expect((await p.call(undefined, 'GET', '/v1/stores')).status).toBe(401);
    expect((await p.call(undefined, 'POST', '/v1/stores', { name: 'x', currency: 'SAR' })).status).toBe(401);
  });

  it('makes the subdomain from the name when none is given', async () => {
    const a = await p.signUp();
    const r = await p.call(a.sessionToken, 'POST', '/v1/stores', { name: 'Garden Flowers', currency: 'SAR' });
    expect(r.status).toBe(201);
    expect(StoreBody.parse(r.body).subdomain).toMatch(/^garden-flowers/);
  });

  it('refuses a body that is not the shape, and creates nothing', async () => {
    const a = await p.signUp();
    const before = await p.h.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM stores');
    for (const body of [{}, { name: 'x' }, { name: 5, currency: 'SAR' }, { name: 'x', currency: 'SAR', owner: 'me' }, { name: 'x', currency: 'SAR', subdomain: 7 }]) {
      const r = await p.call(a.sessionToken, 'POST', '/v1/stores', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body).toMatchObject({ code: 'request.invalid' });
    }
    const after = await p.h.td.admin.query<{ n: string }>('SELECT count(*)::text AS n FROM stores');
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("answers the use case's own refusals: unknown currency, a taken or reserved subdomain", async () => {
    const a = await p.signUp();
    const first = await makeStore(a.sessionToken);
    expect((await p.call(a.sessionToken, 'POST', '/v1/stores', { name: 'x', subdomain: subdomain(), currency: 'XXX' })).body).toMatchObject({ code: 'store.currency_invalid' });
    const taken = await p.call(a.sessionToken, 'POST', '/v1/stores', { name: 'x', subdomain: first.subdomain, currency: 'SAR' });
    expect(taken.status).toBe(409);
    expect(taken.body).toMatchObject({ code: 'store.subdomain_taken' });
    const reserved = await p.call(a.sessionToken, 'POST', '/v1/stores', { name: 'x', subdomain: 'admin', currency: 'SAR' });
    expect(reserved.status).toBe(400);
    expect(reserved.body).toMatchObject({ code: 'store.subdomain_reserved' });
  });

  it('puts a store.created event in the outbox with the store', async () => {
    const a = await p.signUp();
    const store = await makeStore(a.sessionToken);
    const events = await p.h.td.admin.query('SELECT type, payload FROM outbox_events WHERE store_id = $1', [store.id]);
    expect(events.rows).toEqual([{ type: 'store.created', payload: { ownerId: a.accountId, status: 'pending_review' } }]);
  });
});

describe('the owner changes the store', () => {
  it('renames, stars, changes the subdomain, closes and reopens', async () => {
    const a = await p.signUp();
    const store = await makeStore(a.sessionToken);
    const base = `/v1/stores/${store.id}`;
    await activate(a, store);

    const renamed = await p.call(a.sessionToken, 'PATCH', base, { name: 'Renamed' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: store.id, name: 'Renamed' });

    const starred = await p.call(a.sessionToken, 'PUT', `${base}/starred`, { starred: true });
    expect(starred.body).toMatchObject({ starred: true });

    const sub = subdomain();
    const moved = await p.call(a.sessionToken, 'PUT', `${base}/subdomain`, { subdomain: sub });
    expect(moved.body).toMatchObject({ subdomain: sub });

    const closed = await p.call(a.sessionToken, 'POST', `${base}/close`);
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ status: 'closed' });

    const reopened = await p.call(a.sessionToken, 'POST', `${base}/reopen`);
    expect(reopened.body).toMatchObject({ status: 'active' });
  });

  it('refuses a body that is not the shape', async () => {
    const a = await p.signUp();
    const store = await makeStore(a.sessionToken);
    const base = `/v1/stores/${store.id}`;
    expect((await p.call(a.sessionToken, 'PATCH', base, {})).status).toBe(400);
    expect((await p.call(a.sessionToken, 'PATCH', base, { name: 'x', status: 'active' })).status).toBe(400);
    expect((await p.call(a.sessionToken, 'PUT', `${base}/starred`, { starred: 'yes' })).status).toBe(400);
    expect((await p.call(a.sessionToken, 'PUT', `${base}/subdomain`, {})).status).toBe(400);
    expect((await p.call(a.sessionToken, 'PATCH', base, { name: '' })).body).toMatchObject({ code: 'store.name_invalid' });
  });

  it("answers another account's store, and a store that does not exist, exactly alike: 404", async () => {
    const a = await p.signUp();
    const b = await p.signUp();
    const store = await makeStore(a.sessionToken);
    const foreign = await p.call(b.sessionToken, 'PATCH', `/v1/stores/${store.id}`, { name: 'Mine now' });
    const unknown = await p.call(b.sessionToken, 'PATCH', `/v1/stores/${randomUUID()}`, { name: 'Mine now' });
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect((await p.call(a.sessionToken, 'GET', '/v1/stores')).body).toMatchObject([{ name: 'Mine' }]);
  });

  it('is open to an account with the platform-admin flag that owns the store: the merchant surface knows only accounts', async () => {
    const a = await p.signUp();
    await makeAdmin(p.h, a.accountId);
    const store = await makeStore(a.sessionToken, 'Admin shop');
    const renamed = await p.call(a.sessionToken, 'PATCH', `/v1/stores/${store.id}`, { name: 'Still mine' });
    expect(renamed.status).toBe(200);
    const line = await p.h.td.admin.query('SELECT actor_kind, outcome FROM audit_log WHERE store_id = $1 AND action = $2', [store.id, 'PATCH /v1/stores/:storeId']);
    expect(line.rows).toEqual([{ actor_kind: 'owner', outcome: 'ok' }]);
  });

  it('leaves an audit line of the HTTP edge for each write, by route pattern and never by real id', async () => {
    const a = await p.signUp();
    const store = await makeStore(a.sessionToken);
    await activate(a, store);
    await p.call(a.sessionToken, 'POST', `/v1/stores/${store.id}/close`);
    const lines = await p.h.td.admin.query<{ action: string; actor_kind: string; request_id: string }>(
      "SELECT action, actor_kind, request_id FROM audit_log WHERE store_id = $1 AND entity_type = 'route'",
      [store.id],
    );
    expect(lines.rows.map((l) => l.action)).toEqual(['POST /v1/stores/:storeId/close']);
    expect(lines.rows[0]?.actor_kind).toBe('owner');
    expect(lines.rows[0]?.request_id).not.toBe('');
    expect(JSON.stringify(lines.rows)).not.toContain(store.id);
  });
});

describe('members', () => {
  it('the owner invites a staff account, lists, changes its groups and removes it', async () => {
    const owner = await p.signUp();
    const staff = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    const base = `/v1/stores/${store.id}/members`;

    const invited = await p.call(owner.sessionToken, 'POST', base, { accountId: staff.accountId, groups: ['orders'] });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({ accountId: staff.accountId, role: 'staff', groups: ['orders'] });

    const list = await p.call(owner.sessionToken, 'GET', base);
    expect(Members.parse(list.body).map((m) => `${m.role}:${m.accountId}`)).toEqual([`owner:${owner.accountId}`, `staff:${staff.accountId}`]);

    const changed = await p.call(owner.sessionToken, 'PUT', `${base}/${staff.accountId}`, { groups: ['orders', 'content'] });
    expect(changed.body).toMatchObject({ groups: ['orders', 'content'] });

    expect((await p.call(owner.sessionToken, 'DELETE', `${base}/${staff.accountId}`)).status).toBe(204);
    expect((await p.call(owner.sessionToken, 'GET', base)).body).toHaveLength(1);
  });

  it('a staff member sees the store as theirs but cannot manage members: 403, logged with the scope', async () => {
    const owner = await p.signUp();
    const staff = await p.signUp();
    const other = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    await p.call(owner.sessionToken, 'POST', `/v1/stores/${store.id}/members`, { accountId: staff.accountId, groups: ['catalog', 'orders', 'content', 'theme', 'settings'] });
    const denied = await p.call(staff.sessionToken, 'POST', `/v1/stores/${store.id}/members`, { accountId: other.accountId, groups: [] });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ code: 'actor.scope_missing' });
    expect((await p.call(staff.sessionToken, 'GET', `/v1/stores/${store.id}/members`)).status).toBe(403);
    expect((await p.call(staff.sessionToken, 'PATCH', `/v1/stores/${store.id}`, { name: 'Hijack' })).status).toBe(403);
    expect((await p.call(staff.sessionToken, 'POST', `/v1/stores/${store.id}/close`)).status).toBe(403);
    const line = await p.h.td.admin.query("SELECT actor_kind, outcome, scope FROM audit_log WHERE store_id = $1 AND action = $2 AND outcome = 'denied'", [store.id, 'POST /v1/stores/:storeId/members']);
    expect(line.rows).toEqual([{ actor_kind: 'staff', outcome: 'denied', scope: 'write_staff' }]);
    expect((await p.call(owner.sessionToken, 'GET', '/v1/stores')).body).toMatchObject([{ name: 'Mine' }]);
  });

  it('a stranger to the store is told it does not exist, never that it is forbidden', async () => {
    const owner = await p.signUp();
    const stranger = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    for (const [method, url] of [
      ['GET', `/v1/stores/${store.id}/members`],
      ['POST', `/v1/stores/${store.id}/members`],
      ['DELETE', `/v1/stores/${store.id}/members/${owner.accountId}`],
    ] as const) {
      const r = await p.call(stranger.sessionToken, method, url, method === 'POST' ? { accountId: stranger.accountId, groups: [] } : undefined);
      expect(r.status, `${method} ${url}`).toBe(404);
      expect(r.body).toMatchObject({ code: 'store.not_found' });
    }
  });

  it('refuses to add an account that does not exist, a group that does not exist, or the owner twice', async () => {
    const owner = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    const base = `/v1/stores/${store.id}/members`;
    const ghost = await p.call(owner.sessionToken, 'POST', base, { accountId: randomUUID(), groups: [] });
    expect(ghost.status).toBe(404);
    expect(ghost.body).toMatchObject({ code: 'store.account_not_found' });
    const staff = await p.signUp();
    expect((await p.call(owner.sessionToken, 'POST', base, { accountId: staff.accountId, groups: ['staff'] })).body).toMatchObject({ code: 'store.group_unknown' });
    const again = await p.call(owner.sessionToken, 'POST', base, { accountId: owner.accountId, groups: [] });
    expect(again.status).toBe(409);
    expect((await p.call(owner.sessionToken, 'DELETE', `${base}/${owner.accountId}`)).body).toMatchObject({ code: 'store.owner_protected' });
  });

  it('refuses a body that is not the shape', async () => {
    const owner = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    const base = `/v1/stores/${store.id}/members`;
    for (const body of [{}, { accountId: 'x' }, { groups: [] }, { accountId: randomUUID(), groups: 'orders' }, { accountId: randomUUID(), groups: [1] }, { accountId: randomUUID(), groups: [], role: 'owner' }]) {
      expect((await p.call(owner.sessionToken, 'POST', base, body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('a store that is still waiting for review', () => {
  it('cannot be closed by its owner: the life cycle has no such move', async () => {
    const a = await p.signUp();
    const store = await makeStore(a.sessionToken);
    const r = await p.call(a.sessionToken, 'POST', `/v1/stores/${store.id}/close`);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: 'store.transition_invalid' });
  });
});

describe('a closed store', () => {
  it('can be reopened by its owner and by nobody else', async () => {
    const owner = await p.signUp();
    const staff = await p.signUp();
    const store = await makeStore(owner.sessionToken);
    await activate(owner, store);
    await p.call(owner.sessionToken, 'POST', `/v1/stores/${store.id}/members`, { accountId: staff.accountId, groups: ['settings'] });
    await p.call(owner.sessionToken, 'POST', `/v1/stores/${store.id}/close`);
    // The staff member no longer has the store at all.
    expect((await p.call(staff.sessionToken, 'PATCH', `/v1/stores/${store.id}`, { name: 'x' })).status).toBe(404);
    expect((await p.call(owner.sessionToken, 'POST', `/v1/stores/${store.id}/reopen`)).status).toBe(200);
  });
});
