// UI-9: an admin enters a merchant's store with a written reason and a FRESH second-step code;
// the entry lasts 30 minutes and no longer, shows in the audit log, and the merchant sees it
// in their own log. Through the real sign-in, the real tables and the real authenticators.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_ADMIN_STORE_SCOPES } from '../../src/kernel/permissions.ts';
import { ENTRY_MS } from '../../src/modules/admin/index.ts';
import { forceStatus } from '../stores/kit.ts';
import { MINUTE, SECOND, code, createAdminRig, merchantStore, signInAdmin, type AdminRig, type SignedIn } from './kit.ts';

let rig: AdminRig;
let admin: SignedIn;
const clock = () => rig.stores.clock;

beforeAll(async () => {
  rig = await createAdminRig();
  admin = await signInAdmin(rig);
});

afterAll(async () => {
  await rig.stores.td.drop();
});


async function enter(storeId: string, reason = 'تحقق من مشكلة في الدفع عند الاستلام') {
  clock().advance(30 * SECOND);
  return rig.admin.enterStore(admin.account.principal, storeId, { reason, code: code(admin.secret, rig) });
}

describe('UI-9: what an entry asks for', () => {
  it('a written reason: none, blank or a single letter is refused, and nothing is made', async () => {
    const { store } = await merchantStore(rig);
    for (const reason of ['', '   ', 'x']) {
      clock().advance(30 * SECOND);
      await expect(rig.admin.enterStore(admin.account.principal, store.id, { reason, code: code(admin.secret, rig) })).rejects.toMatchObject({ code: 'admin.reason_required' });
    }
    expect((await rig.stores.td.admin.query('SELECT count(*)::int AS n FROM admin_impersonations WHERE store_id = $1', [store.id])).rows).toEqual([{ n: 0 }]);
  });

  it('a second-step code: none, wrong, malformed, or the very one that signed in are refused', async () => {
    const { store } = await merchantStore(rig);
    await expect(rig.admin.enterStore(admin.account.principal, store.id, { reason: 'فحص الطلب', code: '' })).rejects.toMatchObject({ code: 'admin.mfa_required' });
    clock().advance(60 * SECOND);
    await expect(rig.admin.enterStore(admin.account.principal, store.id, { reason: 'فحص الطلب', code: '000000' })).rejects.toMatchObject({ code: 'admin.mfa_invalid' });
    await expect(rig.admin.enterStore(admin.account.principal, store.id, { reason: 'فحص الطلب', code: 'abcdef' })).rejects.toMatchObject({ code: 'admin.mfa_invalid' });
    // The code that was typed at sign-in, still inside its window, is no fresh check.
    const fresh = await signInAdmin(rig);
    await expect(rig.admin.enterStore(fresh.account.principal, store.id, { reason: 'فحص الطلب', code: code(fresh.secret, rig) })).rejects.toMatchObject({ code: 'admin.mfa_invalid' });
    expect((await rig.stores.td.admin.query('SELECT count(*)::int AS n FROM admin_impersonations WHERE store_id = $1', [store.id])).rows).toEqual([{ n: 0 }]);
  });

  it('a code works once: the same code cannot start two entries', async () => {
    const { store } = await merchantStore(rig);
    clock().advance(60 * SECOND);
    const input = { reason: 'فحص الطلب', code: code(admin.secret, rig) };
    await rig.admin.enterStore(admin.account.principal, store.id, input);
    await expect(rig.admin.enterStore(admin.account.principal, store.id, input)).rejects.toMatchObject({ code: 'admin.mfa_invalid' });
  });

  it('only a platform admin may enter, and a store that is not there answers like one that is not', async () => {
    const { owner, store } = await merchantStore(rig);
    await expect(rig.admin.enterStore(owner, store.id, { reason: 'فحص الطلب', code: '123456' })).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rig.admin.enterStore(undefined, store.id, { reason: 'فحص الطلب', code: '123456' })).rejects.toMatchObject({ kind: 'unauthenticated' });
    clock().advance(60 * SECOND);
    await expect(rig.admin.enterStore(admin.account.principal, '99999999-9999-4999-8999-999999999999', { reason: 'فحص الطلب', code: code(admin.secret, rig) })).rejects.toMatchObject({ code: 'store.not_found' });
    await expect(rig.admin.enterStore(admin.account.principal, 'not-an-id', { reason: 'فحص الطلب', code: '123456' })).rejects.toMatchObject({ code: 'store.not_found' });
  });
});

describe('UI-9: a deleted store', () => {
  it('cannot be entered: it answers like a store that is not there, and no entry is made', async () => {
    const { store } = await merchantStore(rig);
    await forceStatus(rig.stores, store.id, 'deleted');
    clock().advance(60 * SECOND);
    await expect(rig.admin.enterStore(admin.account.principal, store.id, { reason: 'فحص الطلب', code: code(admin.secret, rig) })).rejects.toMatchObject({ kind: 'not_found', code: 'store.not_found' });
    expect((await rig.stores.td.admin.query('SELECT count(*)::int AS n FROM admin_impersonations WHERE store_id = $1', [store.id])).rows).toEqual([{ n: 0 }]);
  });
});

describe('UI-9: the entry lasts 30 minutes', () => {
  it('opens the one store for reading, and shuts at the 30th minute', async () => {
    const { store, owner } = await merchantStore(rig, true);
    const other = await merchantStore(rig, true);
    const started = rig.stores.clock.now();
    const entry = await enter(store.id);
    expect(entry.expiresAt.getTime() - entry.startedAt.getTime()).toBe(ENTRY_MS);
    expect(ENTRY_MS).toBe(30 * MINUTE);
    expect(entry.token.startsWith('imp_')).toBe(true);

    const authenticate = rig.admin.entryAuthenticator(rig.identity.authenticator);
    const actors = rig.admin.entryActors(rig.stores.strict);
    const principal = await authenticate.authenticate(entry.token);
    expect(principal).toEqual(admin.account.principal);

    // The actor is a platform admin in THAT store, with the reading scopes and no write.
    const actor = await actors.actorIn(admin.account.principal, store.id);
    expect(actor).toMatchObject({ kind: 'platform_admin', storeId: store.id });
    expect([...(actor?.scopes ?? [])].toSorted()).toEqual([...PLATFORM_ADMIN_STORE_SCOPES].toSorted());
    expect([...(actor?.scopes ?? [])].some((s) => s.startsWith('write_'))).toBe(false);
    // Not in any other store, and the merchant's own way in is untouched.
    expect(await actors.actorIn(admin.account.principal, other.store.id)).toBeUndefined();
    expect(await actors.actorIn(owner, store.id)).toMatchObject({ kind: 'owner' });

    // One second before the 30th minute: still in. At it: out, with the same token.
    clock().set(new Date(started.getTime() + 30 * SECOND + ENTRY_MS - SECOND));
    expect(await authenticate.authenticate(entry.token)).toEqual(admin.account.principal);
    expect(await actors.actorIn(admin.account.principal, store.id)).toBeDefined();
    clock().set(entry.expiresAt);
    expect(await authenticate.authenticate(entry.token)).toBeUndefined();
    expect(await actors.actorIn(admin.account.principal, store.id)).toBeUndefined();
    expect(await rig.admin.currentEntry(admin.account.principal)).toBeUndefined();
  });

  it('the banner has what it needs for the whole time: the store, the end, and nothing for anyone else', async () => {
    const { store, owner } = await merchantStore(rig, true);
    const entry = await enter(store.id);
    const during = await rig.admin.currentEntry(admin.account.principal);
    expect(during).toMatchObject({ storeId: store.id, expiresAt: entry.expiresAt, startedAt: entry.startedAt });
    expect(await rig.admin.currentEntry(owner)).toBeUndefined();
    expect(await rig.admin.currentEntry(undefined)).toBeUndefined();
    clock().advance(10 * MINUTE);
    expect(await rig.admin.currentEntry(admin.account.principal)).toMatchObject({ storeId: store.id });
  });

  it('hands the panel the store the admin is inside, as an admin is in it: read scopes only, so the panel can open it (UI-9)', async () => {
    const { store } = await merchantStore(rig, true);
    await enter(store.id);
    const during = await rig.admin.currentEntry(admin.account.principal);
    expect(during?.store).toMatchObject({ id: store.id, name: store.name, subdomain: store.subdomain, role: 'platform_admin', currency: store.currency, locale: store.locale });
    expect(during?.store.scopes).toEqual([...PLATFORM_ADMIN_STORE_SCOPES].toSorted((a, b) => a.localeCompare(b)));
    expect(during?.store.scopes.some((scope) => scope.startsWith('write_'))).toBe(false);
  });

  it('the admin leaves with the token the panel holds: it ends that entry and no other, and the token stops working', async () => {
    const first = await merchantStore(rig, true);
    const entry = await enter(first.store.id);
    const authenticate = rig.admin.entryAuthenticator({ authenticate: () => Promise.resolve(undefined) });
    expect(await authenticate.authenticate(entry.token)).toEqual(admin.account.principal);
    await rig.admin.leaveEntry(admin.account.principal);
    expect(await authenticate.authenticate(entry.token)).toBeUndefined();
    expect(await rig.admin.currentEntry(admin.account.principal)).toBeUndefined();
    const ended = await rig.stores.td.admin.query("SELECT details FROM audit_log WHERE store_id = $1 AND action = 'admin.entry.ended'", [first.store.id]);
    expect(ended.rows).toHaveLength(1);
    // Nothing to leave is no error, and an ordinary account has no entry to leave.
    await rig.admin.leaveEntry(admin.account.principal);
    await expect(rig.admin.leaveEntry(first.owner)).rejects.toMatchObject({ kind: 'forbidden' });
  });

  it('leaving early ends it, and a new entry ends the old one: one at a time', async () => {
    const first = await merchantStore(rig, true);
    const second = await merchantStore(rig, true);
    const a = await enter(first.store.id);
    const b = await enter(second.store.id);
    const authenticate = rig.admin.entryAuthenticator({ authenticate: () => Promise.resolve(undefined) });
    expect(await authenticate.authenticate(a.token)).toBeUndefined();
    expect(await authenticate.authenticate(b.token)).toEqual(admin.account.principal);
    await rig.admin.leaveStore(admin.account.principal, second.store.id);
    expect(await authenticate.authenticate(b.token)).toBeUndefined();
    const ended = await rig.stores.td.admin.query('SELECT action FROM audit_log WHERE store_id = ANY($1) AND action = $2 ORDER BY created_at', [[first.store.id, second.store.id], 'admin.entry.ended']);
    expect(ended.rows).toHaveLength(2);
  });

  it('an admin taken off the list is out of the store at once, with the token still unexpired', async () => {
    const other = await signInAdmin(rig);
    const { store } = await merchantStore(rig, true);
    clock().advance(30 * SECOND);
    const entry = await rig.admin.enterStore(other.account.principal, store.id, { reason: 'فحص الطلب', code: code(other.secret, rig) });
    const authenticate = rig.admin.entryAuthenticator({ authenticate: () => Promise.resolve(undefined) });
    expect(await authenticate.authenticate(entry.token)).toBeDefined();
    await rig.stores.td.admin.query('UPDATE accounts SET is_platform_admin = false WHERE id = $1', [other.account.accountId]);
    expect(await authenticate.authenticate(entry.token)).toBeUndefined();
  });

  it('a made-up or merchant bearer is not an entry', async () => {
    const authenticate = rig.admin.entryAuthenticator({ authenticate: () => Promise.resolve(undefined) });
    expect(await authenticate.authenticate(`imp_${'A'.repeat(43)}`)).toBeUndefined();
    expect(await authenticate.authenticate('B'.repeat(43))).toBeUndefined();
  });
});

describe('UI-9: the entry is recorded, and the merchant sees it', () => {
  it('writes the audit log of the store with who, why and until when', async () => {
    const { store } = await merchantStore(rig, true);
    const entry = await enter(store.id, 'شكوى من تأخر الطلبات');
    const lines = await rig.stores.td.admin.query<{ actor_kind: string; actor_id: string; details: { reason: string; expiresAt: string } }>(
      "SELECT actor_kind, actor_id, details FROM audit_log WHERE store_id = $1 AND action = 'admin.entry.started'",
      [store.id],
    );
    expect(lines.rows).toEqual([{ actor_kind: 'platform_admin', actor_id: admin.account.accountId, details: { reason: 'شكوى من تأخر الطلبات', expiresAt: entry.expiresAt.toISOString() } }]);
    // The line is in the platform's audit screen too.
    const page = await rig.admin.auditLog(admin.account.principal, { storeId: store.id, action: 'admin.entry' });
    expect(page.items.map((r) => r.action)).toContain('admin.entry.started');
  });

  it('shows the merchant, the owner and nobody else, each entry with its reason and its end', async () => {
    const { store, owner } = await merchantStore(rig, true);
    const entry = await enter(store.id, 'مراجعة قبل الموافقة');
    const log = await rig.admin.accessLog(owner, store.id);
    expect(log).toEqual([{ id: entry.id, reason: 'مراجعة قبل الموافقة', startedAt: entry.startedAt, expiresAt: entry.expiresAt, endedAt: undefined }]);
    // The merchant's log never says which admin: the platform team did.
    expect(JSON.stringify(log)).not.toContain(admin.account.accountId);
    const stranger = (await merchantStore(rig)).owner;
    await expect(rig.admin.accessLog(stranger, store.id)).rejects.toMatchObject({ code: 'store.not_found' });
    await expect(rig.admin.accessLog(undefined, store.id)).rejects.toMatchObject({ kind: 'unauthenticated' });
    await rig.admin.leaveStore(admin.account.principal, store.id);
    expect((await rig.admin.accessLog(owner, store.id))[0]?.endedAt).toBeInstanceOf(Date);
  });
});
