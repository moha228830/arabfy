// What the page calls "projects": create, list, rename, star, change the link.
// Spec 13.2 and 13.3 (GET and POST /api/projects, rename, star, change link).
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OWNER_SCOPES, scopesOfGroups } from '../../src/kernel/actor.ts';
import { isAppError } from '../../src/kernel/errors.ts';
import { account, admin, adminActor, createRig, makeActiveStore, makeStore, mustActor, ownerActor, START, DAY, type Rig } from './kit.ts';

const sorted = (scopes: Iterable<string>): string[] => [...scopes].toSorted((x, y) => x.localeCompare(y));

let rig: Rig;

beforeAll(async () => {
  rig = await createRig();
});

afterAll(async () => {
  await rig.td.drop();
});

async function failure(run: Promise<unknown>): Promise<{ kind: string; code: string } | undefined> {
  try {
    await run;
    return undefined;
  } catch (error) {
    if (!isAppError(error)) throw error;
    return { kind: error.kind, code: error.code };
  }
}

describe('creating a store', () => {
  it('makes it pending review, with the creator as owner, one default location and the given currency', async () => {
    const owner = account();
    rig.clock.set(START);
    const store = await rig.service.createStore(owner, { name: 'Roses', subdomain: 'roses-shop', currency: 'KWD' });
    expect(store).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: 'Roses',
      subdomain: 'roses-shop',
      status: 'pending_review',
      starred: false,
      paused: false,
      currency: 'KWD',
      locale: 'ar',
      role: 'owner',
      scopes: [...OWNER_SCOPES].toSorted((a, b) => a.localeCompare(b)),
      createdAt: START,
    });
    const row = await rig.td.admin.query('SELECT owner_account_id, default_locale FROM stores WHERE id = $1', [store.id]);
    expect(row.rows[0]).toEqual({ owner_account_id: owner.id, default_locale: 'ar' });
  });

  it('keeps a chosen locale, and trims the name', async () => {
    const store = await rig.service.createStore(account(), { name: '  Shop  ', subdomain: 'locale-shop', currency: 'USD', locale: 'en' });
    expect([store.name, store.locale]).toEqual(['Shop', 'en']);
  });

  it('refuses an empty or too long name, an unknown currency or locale, and a missing principal; nothing is created', async () => {
    const before = await rig.td.admin.query('SELECT count(*)::int AS n FROM stores');
    const ok = { name: 'Fine', currency: 'SAR' } as const;
    expect(await failure(rig.service.createStore(account(), { ...ok, name: '   ' }))).toEqual({ kind: 'invalid', code: 'store.name_invalid' });
    expect(await failure(rig.service.createStore(account(), { ...ok, name: 'x'.repeat(81) }))).toEqual({ kind: 'invalid', code: 'store.name_invalid' });
    expect(await failure(rig.service.createStore(account(), { ...ok, currency: 'XXX' }))).toEqual({ kind: 'invalid', code: 'store.currency_invalid' });
    expect(await failure(rig.service.createStore(account(), { ...ok, locale: 'fr' }))).toEqual({ kind: 'invalid', code: 'store.locale_invalid' });
    // @ts-expect-error the edge never passes undefined, but a use case must refuse it
    expect((await failure(rig.service.createStore(undefined, ok)))?.kind).toBe('unauthenticated');
    expect(await rig.td.admin.query('SELECT count(*)::int AS n FROM stores')).toMatchObject({ rows: before.rows });
  });

  it('accepts every currency the money module knows', async () => {
    for (const currency of ['KWD', 'BHD', 'OMR', 'QAR', 'SAR', 'AED', 'EGP', 'USD'] as const) {
      const store = await rig.service.createStore(account(), { name: 'Money', subdomain: `money-${currency.toLowerCase()}`, currency });
      expect(store.currency).toBe(currency);
    }
  });

  it('records who created it in the audit log, with the kind of the actor', async () => {
    const owner = account();
    const store = await rig.service.createStore(owner, { name: 'Audited', subdomain: 'audited-shop', currency: 'SAR' });
    const rows = await rig.td.admin.query('SELECT actor_id, actor_kind, action, entity_type, entity_id, details FROM audit_log WHERE store_id = $1', [store.id]);
    expect(rows.rows).toEqual([
      { actor_id: owner.id, actor_kind: 'account', action: 'store.created', entity_type: 'store', entity_id: store.id, details: { actorKind: 'account' } },
    ]);
  });
});

describe('listing my stores', () => {
  it('lists what the page needs, for owned and for staffed stores, never another account\'s', async () => {
    const me = account();
    const mine = await makeStore(rig, me, { name: 'Mine', subdomain: 'list-mine' });
    const theirs = await makeStore(rig, account(), { name: 'Theirs', subdomain: 'list-theirs' });
    await rig.service.inviteStaff(ownerActor(theirs.owner, theirs.store.id), { accountId: me.id, groups: ['orders'] });
    await makeStore(rig, account(), { name: 'Nobody', subdomain: 'list-nobody' });
    const list = await rig.service.listMyStores(me);
    expect(list.map((s) => `${s.subdomain}:${s.role}`).toSorted((a, b) => a.localeCompare(b))).toEqual(['list-mine:owner', 'list-theirs:staff']);
    expect(list.find((s) => s.id === mine.store.id)).toEqual(mine.store);
  });

  it('says what the caller may do in each store: everything for the owner, the groups\' scopes for staff, nothing for a member with no group', async () => {
    const me = account();
    const mine = await makeStore(rig, me, { name: 'Mine', subdomain: 'scopes-mine' });
    const a = await makeStore(rig, account(), { name: 'A', subdomain: 'scopes-a' });
    const b = await makeStore(rig, account(), { name: 'B', subdomain: 'scopes-b' });
    await rig.service.inviteStaff(ownerActor(a.owner, a.store.id), { accountId: me.id, groups: ['catalog'] });
    await rig.service.inviteStaff(ownerActor(b.owner, b.store.id), { accountId: me.id, groups: [] });
    const list = await rig.service.listMyStores(me);
    expect(list.find((s) => s.id === mine.store.id)?.scopes).toEqual(sorted(OWNER_SCOPES));
    expect(list.find((s) => s.id === a.store.id)?.scopes).toEqual(sorted(scopesOfGroups(['catalog'])));
    expect(list.find((s) => s.id === a.store.id)?.scopes).not.toContain('read_orders');
    expect(list.find((s) => s.id === b.store.id)?.scopes).toEqual([]);
  });

  it('puts starred stores first, then the newest', async () => {
    const me = account();
    const first = await makeStore(rig, me, { subdomain: 'order-first' });
    rig.clock.advance(1000);
    const second = await makeStore(rig, me, { subdomain: 'order-second' });
    rig.clock.advance(1000);
    const third = await makeStore(rig, me, { subdomain: 'order-third' });
    expect((await rig.service.listMyStores(me)).map((s) => s.id)).toEqual([third.store.id, second.store.id, first.store.id]);
    await rig.service.starStore(ownerActor(me, first.store.id), { starred: true });
    expect((await rig.service.listMyStores(me)).map((s) => s.id)).toEqual([first.store.id, third.store.id, second.store.id]);
  });

  it('keeps a closed store (the owner may reopen it) and drops a deleted one', async () => {
    const me = account();
    const kept = await makeActiveStore(rig, me, { subdomain: 'list-closed' });
    const gone = await makeActiveStore(rig, me, { subdomain: 'list-deleted' });
    rig.clock.set(START);
    await rig.service.closeStore(ownerActor(me, gone.store.id));
    rig.clock.advance(10 * DAY);
    await rig.service.closeStore(ownerActor(me, kept.store.id));
    rig.clock.advance(20 * DAY);
    expect(await rig.service.deleteClosedStores(rig.clock.now())).toEqual([gone.store.id]);
    const list = await rig.service.listMyStores(me);
    expect(list.map((s) => [s.subdomain, s.status])).toEqual([['list-closed', 'closed']]);
  });

  it('is empty for an account with no store, and refuses no principal', async () => {
    expect(await rig.service.listMyStores(account())).toEqual([]);
    // @ts-expect-error the edge never passes undefined, but a use case must refuse it
    expect((await failure(rig.service.listMyStores(undefined)))?.kind).toBe('unauthenticated');
  });

  it('a platform admin lists the stores of their own account, not every store', async () => {
    const principal = admin();
    await makeStore(rig, account(), { subdomain: 'admin-not-mine' });
    expect(await rig.service.listMyStores(principal)).toEqual([]);
  });
});

describe('rename, star, change the link: the owner alone', () => {
  it('the owner renames and the list shows it', async () => {
    const { owner, store } = await makeStore(rig, account(), { name: 'Before', subdomain: 'rename-me' });
    const renamed = await rig.service.renameStore(ownerActor(owner, store.id), { name: '  After  ' });
    expect(renamed).toEqual({ ...store, name: 'After' });
    expect((await rig.service.listMyStores(owner))[0]?.name).toBe('After');
  });

  it('refuses an empty or long name and leaves the old one', async () => {
    const { owner, store } = await makeStore(rig, account(), { name: 'Keep', subdomain: 'rename-keep' });
    const actor = ownerActor(owner, store.id);
    expect(await failure(rig.service.renameStore(actor, { name: ' ' }))).toEqual({ kind: 'invalid', code: 'store.name_invalid' });
    expect(await failure(rig.service.renameStore(actor, { name: 'y'.repeat(81) }))).toEqual({ kind: 'invalid', code: 'store.name_invalid' });
    expect((await rig.service.listMyStores(owner))[0]?.name).toBe('Keep');
  });

  it('stars and unstars', async () => {
    const { owner, store } = await makeStore(rig);
    const actor = ownerActor(owner, store.id);
    expect((await rig.service.starStore(actor, { starred: true })).starred).toBe(true);
    expect((await rig.service.starStore(actor, { starred: false })).starred).toBe(false);
  });

  it('changes the link, and the host follows', async () => {
    const { owner, store } = await makeStore(rig, account(), { subdomain: 'link-before' });
    const moved = await rig.service.changeSubdomain(ownerActor(owner, store.id), { subdomain: 'link-after' });
    expect(moved.subdomain).toBe('link-after');
    expect(await rig.td.db.resolveStore('link-after.example.test')).toMatchObject({ id: store.id });
    expect(await rig.td.db.resolveStore('link-before.example.test')).toBeUndefined();
  });

  it('staff with every group and a platform admin are refused (403), and nothing changes', async () => {
    const { owner, store } = await makeStore(rig, account(), { name: 'Locked', subdomain: 'locked-shop' });
    const staff = account();
    await rig.service.inviteStaff(ownerActor(owner, store.id), {
      accountId: staff.id,
      groups: ['catalog', 'orders', 'content', 'theme', 'settings'],
    });
    for (const actor of [await mustActor(rig, staff, store.id), adminActor(admin(), store.id)]) {
      expect((await failure(rig.service.renameStore(actor, { name: 'Hacked' })))?.kind).toBe('forbidden');
      expect((await failure(rig.service.starStore(actor, { starred: true })))?.kind).toBe('forbidden');
      expect((await failure(rig.service.changeSubdomain(actor, { subdomain: 'hacked-shop' })))?.kind).toBe('forbidden');
    }
    expect((await rig.service.listMyStores(owner))[0]).toMatchObject({ name: 'Locked', starred: false, subdomain: 'locked-shop' });
  });

  it('a deleted store cannot be renamed', async () => {
    const { owner, store } = await makeActiveStore(rig);
    rig.clock.set(START);
    await rig.service.closeStore(ownerActor(owner, store.id));
    rig.clock.advance(30 * DAY);
    await rig.service.deleteClosedStores(rig.clock.now());
    expect(await failure(rig.service.renameStore(ownerActor(owner, store.id), { name: 'Zombie' }))).toEqual({ kind: 'not_found', code: 'store.not_found' });
  });

  it('records each change in the audit log with the actor', async () => {
    const { owner, store } = await makeStore(rig, account(), { subdomain: 'audit-changes' });
    const actor = ownerActor(owner, store.id);
    await rig.service.renameStore(actor, { name: 'New' });
    await rig.service.starStore(actor, { starred: true });
    await rig.service.changeSubdomain(actor, { subdomain: 'audit-changed' });
    const rows = await rig.td.admin.query<{ action: string; actor_id: string; details: unknown }>(
      'SELECT action, actor_id, details FROM audit_log WHERE store_id = $1 ORDER BY created_at, action',
      [store.id],
    );
    expect(rows.rows.map((r) => r.action).toSorted()).toEqual(['store.created', 'store.renamed', 'store.starred', 'store.subdomain_changed']);
    expect(rows.rows.every((r) => r.actor_id === owner.id)).toBe(true);
    expect(rows.rows.every((r) => JSON.stringify(r.details).includes('"actorKind":"owner"') || JSON.stringify(r.details).includes('"actorKind":"account"'))).toBe(true);
  });

  it('writes only through the store its transaction was opened for', async () => {
    const a = await makeStore(rig);
    const b = await makeStore(rig);
    await expect(
      rig.td.db.withStore(a.store.id, (tx) => sql`SELECT rename_store(${b.store.id}, 'Stolen')`.execute(tx)),
    ).rejects.toThrow(/stores\.context/);
    expect((await rig.service.listMyStores(b.owner))[0]?.name).toBe('Test shop');
    // The application role cannot read or write the stores table itself.
    await expect(rig.td.db.withStore(a.store.id, (tx) => sql`SELECT * FROM stores`.execute(tx))).rejects.toThrow(/permission denied/);
    await expect(rig.td.db.withStore(a.store.id, (tx) => sql`UPDATE stores SET name = 'x'`.execute(tx))).rejects.toThrow(/permission denied/);
  });
});
